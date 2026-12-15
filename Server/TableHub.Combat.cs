using Microsoft.AspNetCore.SignalR;

namespace RolagemRpg;

// Combate com turnos. O mestre liga o combate, cadastra os chefes (que ele controla)
// e todos rolam iniciativa. Na sua vez, o jogador escolhe um alvo e rola o ataque; o
// alvo rola Reflexos (empate é da defesa). Se acertou, o atacante rola o dano, que
// perde a resistência do mesmo tipo do alvo e sai direto da vida. Quem cai (vida 0 ou
// menos) só volta com um teste de Medicina de outro jogador (DT 18 + 1 a cada 5 de vida
// negativa), com 3 chances. Tempos: 30 s para o alvo reagir e 1 min para quem está na vez.
public sealed partial class TableHub
{
    private static readonly TimeSpan ReactionTime = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan TurnTime = TimeSpan.FromMinutes(1);
    // Sem inimigos de pé: tempo até o combate terminar sozinho.
    private static readonly TimeSpan AutoEndDelay = TimeSpan.FromSeconds(30);
    private const int MaxFighters = 30;
    private static IHubContext<TableHub>? sharedHub;
    private static System.Threading.Timer? combatClock;

    private static readonly string[] DamageTypes = { "physical", "magic", "pierce" };

    private static void EnsureCombatClock(IHubContext<TableHub> hub)
    {
        sharedHub = hub;
        combatClock ??= new System.Threading.Timer(_ => _ = CombatTick(), null, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(1));
    }

    // ---------- comandos do mestre ----------

    public Task StartCombat() => MasterCombat((room, _) => BeginCombat(room));

    // Começa o combate. Com um combate pronto armado, os chefes, inimigos e NPCs dele
    // entram sozinhos (e o combate pronto desarma).
    private void BeginCombat(RoomState room)
    {
        if (room.Combat is not null)
        {
            throw new HubException("COMBAT_ACTIVE");
        }
        var combat = new CombatState();
        combat.TurnSeconds = room.TurnSeconds;
        combat.DefenseSeconds = room.DefenseSeconds;
        foreach (var player in room.Players.Values.Where(player => !player.IsSpectator && !player.IsMaster).OrderBy(player => player.JoinedAtUtc))
        {
            if (player.AccountId is not null && AccountStore.Instance.Status(player.AccountId) is not null)
            {
                combat.Fighters.Add(new Fighter { Id = Guid.NewGuid().ToString("N")[..12], PlayerId = player.Id });
            }
        }
        room.Undo.Clear();
        room.Combat = combat;
        combat.LastEvent = new CombatEvent("start", null, null, null);
        if (room.ArmedPresetId is { } presetId)
        {
            room.ArmedPresetId = null;
            if (MasterPreset(room, presetId) is { } preset)
            {
                AddPreset(room, combat, preset);
            }
            Persist(CurrentSeat().Code, room);
        }
    }

    public Task AddBoss(BossRequest request) => MasterCombat((room, combat) =>
    {
        if (request is null || combat is null)
        {
            throw new HubException("INVALID_REQUEST");
        }
        if (combat.Fighters.Count >= MaxFighters)
        {
            throw new HubException("TOO_MANY_FIGHTERS");
        }
        // Chefe pronto: vem inteiro do Escudo do mestre (arma, perícias, habilidades, EA).
        if (request.TemplateId is { Length: > 0 } templateId && MasterTemplate(room, templateId) is { } template)
        {
            var fromTemplate = FighterFromTemplate(template);
            combat.Fighters.Add(fromTemplate);
            if (combat.Phase == "turns")
            {
                fromTemplate.Initiative = 0;
            }
            return;
        }
        var name = ValidateText(request.Name, 1, 30, "INVALID_NAME");
        var boss = new Fighter
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            Name = name,
            IsBoss = true,
            HpMax = Math.Clamp(request.Hp, 1, BossTemplate.MaxBossStatus),
            Hp = Math.Clamp(request.Hp, 1, BossTemplate.MaxBossStatus),
            ReflexBonus = Math.Clamp(request.ReflexBonus, -99, 99),
            Resist = new Resistances
            {
                Physical = Math.Clamp(request.ResistPhysical, 0, 999),
                Magic = Math.Clamp(request.ResistMagic, 0, 999),
                Pierce = Math.Clamp(request.ResistPierce, 0, 999),
            },
        };
        combat.Fighters.Add(boss);
        if (combat.Phase == "turns")
        {
            boss.Initiative = 0;
        }
    });

    public Task RemoveFighter(string fighterId) => MasterCombat((room, combat) =>
    {
        var fighter = FindFighter(combat, fighterId);
        var current = combat!.Phase == "turns" ? combat.Current : null;
        combat.Fighters.Remove(fighter);
        if (current == fighter)
        {
            combat.TurnIndex--;
            Advance(combat, room, tick: false);
        }
        else if (current is not null)
        {
            combat.TurnIndex = combat.Fighters.IndexOf(current);
        }
    });

    // Monta a ordem pela iniciativa (maior primeiro) e começa a primeira rodada.
    public Task BeginTurns() => MasterCombat((room, combat) =>
    {
        if (combat is null || combat.Phase != "initiative" || combat.Fighters.Count == 0)
        {
            throw new HubException("INVALID_REQUEST");
        }
        combat.Fighters = combat.Fighters
            // 20 natural primeiro (entre eles, a maior iniciativa), depois os demais, e quem
            // tirou 1 por último (o último é quem tem a menor iniciativa).
            .OrderBy(fighter => fighter.InitiativeNatural == 20 ? 0 : fighter.InitiativeNatural == 1 ? 2 : 1)
            .ThenByDescending(fighter => fighter.Initiative ?? int.MinValue)
            // Empate (livro): começa quem tem mais Agilidade. Chefes não têm atributo.
            .ThenByDescending(fighter => TryAccount(room, fighter) is { } accountId ? AccountStore.Instance.ReadActive(accountId, sheet => sheet.AttributeTotal("agl")) : int.MinValue)
            .ThenBy(fighter => fighter.IsBoss)
            .ToList();
        combat.Phase = "turns";
        combat.Round = 1;
        combat.TurnIndex = -1;
        Advance(combat, room, tick: false);
    });

    // O mestre muda a ordem (a vez continua com quem estava).
    public Task ReorderCombat(string[] fighterIds) => MasterCombat((_, combat) =>
    {
        if (combat is null || fighterIds is null || fighterIds.Length != combat.Fighters.Count
            || fighterIds.Distinct().Count() != fighterIds.Length)
        {
            throw new HubException("INVALID_REQUEST");
        }
        var current = combat.Phase == "turns" ? combat.Current : null;
        combat.Fighters = fighterIds.Select(id => FindFighter(combat, id)).ToList();
        if (current is not null)
        {
            combat.TurnIndex = combat.Fighters.IndexOf(current);
        }
    });

    public Task PauseCombat() => MasterCombat((_, combat) =>
    {
        if (combat is null || combat.Phase != "turns" || combat.Paused)
        {
            throw new HubException("INVALID_REQUEST");
        }
        combat.Paused = true;
        combat.PausedRemaining = combat.StepEndsUtc - DateTime.UtcNow;
        combat.LastEvent = new CombatEvent("paused", null, null, null);
    });

    // Volta exatamente de onde parou (mesma pessoa, mesmo passo, tempo restante).
    public Task ResumeCombat() => MasterCombat((_, combat) =>
    {
        if (combat is null || !combat.Paused)
        {
            throw new HubException("INVALID_REQUEST");
        }
        combat.Paused = false;
        combat.StepEndsUtc = DateTime.UtcNow + (combat.PausedRemaining is { } left && left > TimeSpan.FromSeconds(5) ? left : TimeSpan.FromSeconds(15));
        combat.LastEvent = new CombatEvent("resumed", null, null, null);
    });



    // Piedade: uma chance a mais para quem está caído.
    public Task Mercy(string fighterId) => MasterCombat((room, combat) =>
    {
        var fighter = FindFighter(combat, fighterId);
        if (fighter.Dead || !IsDown(room, fighter))
        {
            throw new HubException("INVALID_REQUEST");
        }
        if (fighter.LastChance)
        {
            fighter.LastChance = false;
            fighter.Chances = 1;
        }
        else
        {
            fighter.Chances = Math.Min(9, fighter.Chances + 1);
        }
        combat!.LastEvent = new CombatEvent("mercy", null, fighter.Id, fighter.Chances);
    });

    // O mestre traz alguém de volta (vida 1 e 3 chances).
    public Task Revive(string fighterId) => MasterCombat((room, combat) =>
    {
        var fighter = FindFighter(combat, fighterId);
        fighter.Dead = false;
        fighter.LastChance = false;
        fighter.Chances = 3;
        fighter.PenaltyArmed = false;
        SetHp(room, fighter, (_, _) => 1);
        combat!.LastEvent = new CombatEvent("revived", null, fighter.Id, null);
    });

    // ---------- ações de quem está na vez ----------

    // Escolhe o alvo: inimigo (ataque) ou aliado caído (socorro com Medicina).
    public Task ChooseTarget(string fighterId) => TurnAction((room, combat, current, actor) =>
    {
        if (combat.Step != "act")
        {
            throw new HubException("WRONG_STEP");
        }
        var target = FindFighter(combat, fighterId);
        if (target == current || target.Dead || (target.LocalHp && target.Hp <= 0))
        {
            throw new HubException("TARGET_UNAVAILABLE");
        }
        // Provocado: só pode mirar em quem provocou (para socorrer um aliado caído, pode).
        if (TauntLock(room, combat, current) is { } taunter && taunter != target && !IsDown(room, target))
        {
            throw new HubException("TAUNTED");
        }
        combat.TargetId = target.Id;
        combat.StepEndsUtc = combat.TurnDeadline();
    });

    // Marca ou desmarca um alvo para uma habilidade em área de vários alvos.
    public Task ToggleAreaTarget(string fighterId) => TurnAction((room, combat, current, actor) =>
    {
        if (combat.Step != "act")
        {
            throw new HubException("WRONG_STEP");
        }
        var target = FindFighter(combat, fighterId);
        if (!Enemies(room, combat, current).Contains(target))
        {
            throw new HubException("TARGET_UNAVAILABLE");
        }
        if (!combat.ChosenTargets.Remove(target.Id))
        {
            combat.ChosenTargets.Add(target.Id);
        }
        combat.StepEndsUtc = combat.TurnDeadline();
    });

    // Quem provocou o lutador (se ainda puder ser alvo).
    private static Fighter? TauntLock(RoomState room, CombatState combat, Fighter fighter)
    {
        if (fighter.TauntedById is not { } id)
        {
            return null;
        }
        var taunter = combat.Fighters.FirstOrDefault(candidate => candidate.Id == id);
        if (taunter is null || taunter.Dead || IsDown(room, taunter) || HpOf(room, taunter) <= 0)
        {
            fighter.TauntedById = null;
            fighter.TauntTurnsLeft = 0;
            return null;
        }
        return taunter;
    }

    // Inimigos de pé de quem ataca (chefe → jogadores; jogador → chefes).
    private static List<Fighter> Enemies(RoomState room, CombatState combat, Fighter attacker) =>
        combat.Fighters.Where(fighter => fighter.IsBoss != attacker.IsBoss && !fighter.Dead && !IsDown(room, fighter) && HpOf(room, fighter) > 0).ToList();

    public Task PassTurn() => TurnAction((room, combat, current, actor) =>
    {
        // Na hora da defesa, o mestre passando a vez é passar a defesa do alvo (o dano entra).
        if (combat.Step == "reflex" && actor.IsMaster && combat.TargetId is not null)
        {
            ForfeitDefense(room, combat, "hitSkipped");
            return;
        }
        if (combat.Step == "areaDefense" && actor.IsMaster)
        {
            ForfeitAreaDefense(room, combat, "areaSkipped");
            return;
        }
        combat.LastEvent = new CombatEvent("passed", current.Id, null, null);
        Advance(combat, room);
    }, allowMaster: true);

    // Economia de ações (Livro do Jogador, seção 12): marca o Movimento ou a Ação Simples do
    // turno e a Reação (que pode ser fora da vez). fighterId: quem (mestre ou dono); null = a vez.
    public async Task UseAction(string kind, string? fighterId)
    {
        if (kind is not ("move" or "simple" or "reaction"))
        {
            throw new HubException("BAD_ACTION");
        }
        var (code, playerId) = CurrentSeat();
        (CombatView? Public, CombatView? Master, string? MasterConnection) views;
        lock (RoomsLock)
        {
            if (!Rooms.TryGetValue(code, out var room) || !room.Players.TryGetValue(playerId, out var actor)
                || actor.ConnectionId != Context.ConnectionId)
            {
                throw new HubException("NOT_IN_ROOM");
            }
            var combat = room.Combat;
            if (combat is null || combat.Phase != "turns" || combat.Paused)
            {
                throw new HubException("NO_COMBAT");
            }
            var fighter = fighterId is null ? combat.Current : FindFighter(combat, fighterId);
            if (fighter is null || !Controls(actor, fighter) || fighter.Dead)
            {
                throw new HubException("NOT_YOUR_TURN");
            }
            // Movimento e Ação Simples: só na vez dele. Reação: a qualquer hora, se pronta.
            if (kind != "reaction" && combat.Current != fighter)
            {
                throw new HubException("NOT_YOUR_TURN");
            }
            switch (kind)
            {
                case "move":
                    fighter.MoveUsed = !fighter.MoveUsed;
                    break;
                case "simple":
                    if (fighter.PotionUsed)
                    {
                        throw new HubException("POTION_USED");
                    }
                    fighter.PotionUsed = true;
                    break;
                default:
                    if (fighter.ReactionCooldown > 0)
                    {
                        throw new HubException("NO_REACTION");
                    }
                    fighter.ReactionCooldown = 2;
                    break;
            }
            combat.LastEvent = new CombatEvent("action-" + kind, fighter.Id, null, null);
            views = CombatViews(room);
        }
        await SendCombat(hubContext.Clients, code, views);
    }

    // ---------- rolagens do combate (chamado dentro do ShareRoll, com a sala travada) ----------

    private bool ApplyCombatRoll(RoomState room, PlayerState actor, RollPayload roll, string kind, List<string> changedAccounts)
    {
        var combat = room.Combat;
        if (kind is "attack" or "reflex" or "medicine" or "initiative")
        {
            if (combat is null || combat.Paused)
            {
                throw new HubException("NO_COMBAT");
            }
        }
        else if (combat is null || combat.Paused || combat.Phase != "turns")
        {
            return false;
        }

        var total = (int)Math.Floor(roll.Total);
        switch (kind)
        {
            case "initiative":
            {
                if (combat!.Phase != "initiative")
                {
                    throw new HubException("WRONG_STEP");
                }
                var fighter = roll.EffectTargetId is not null && actor.IsMaster
                    ? FindFighter(combat, roll.EffectTargetId)
                    : combat.Fighters.FirstOrDefault(candidate => candidate.PlayerId == actor.Id) ?? throw new HubException("NOT_IN_COMBAT");
                if (!Controls(actor, fighter))
                {
                    throw new HubException("NOT_YOUR_TURN");
                }
                fighter.Initiative = total;
                fighter.InitiativeNatural = NaturalD20(roll);
                combat.LastEvent = new CombatEvent("initiative", fighter.Id, null, total);
                return true;
            }
            case "attack":
            {
                var current = RequireTurn(combat!, actor, "act");
                var weapon = current.MasterSide && roll.AbilityId == "weapon";
                var preview = roll.AbilityId is not null && !weapon ? current.Powers.FirstOrDefault(candidate => candidate.Id == roll.AbilityId)
                    ?? (actor.AccountId is { } accountId ? AccountStore.Instance.ReadActive(accountId, sheet => SheetPower(sheet, roll.AbilityId)) : null)
                    : null;
                List<Fighter> areaTargets = new();
                Fighter? target = null;
                if (preview is { IsArea: true })
                {
                    // Área: todos os inimigos, ou os marcados (mais o alvo escolhido).
                    var enemies = Enemies(room, combat!, current);
                    areaTargets = preview.Area == "area" ? enemies
                        : enemies.Where(enemy => combat!.ChosenTargets.Contains(enemy.Id) || enemy.Id == combat.TargetId).ToList();
                    if (areaTargets.Count == 0)
                    {
                        throw new HubException("CHOOSE_TARGET");
                    }
                }
                else
                {
                    target = combat!.TargetId is null ? throw new HubException("CHOOSE_TARGET") : FindFighter(combat, combat.TargetId);
                    if (IsDown(room, target))
                    {
                        throw new HubException("TARGET_UNAVAILABLE");
                    }
                    if (TauntLock(room, combat, current) is { } taunter && taunter != target)
                    {
                        throw new HubException("TAUNTED");
                    }
                }
                // Tipo do ataque e status escolhidos antes de rolar (ou os da habilidade usada,
                // ou a arma do chefe).
                var type = DamageTypes.Contains(roll.DamageType) ? roll.DamageType! : "physical";
                var statusIds = Power.CleanStatuses(new[] { roll.StatusId }).Where(id => id != Power.Taunt).ToList();
                if (roll.AbilityId is null)
                {
                    CheckSilence(current, type);
                }
                Power? power = null;
                if (roll.AbilityId is not null && !weapon && current.MasterSide && current.ChargingPowerId == roll.AbilityId && preview is not null)
                {
                    // Solta a habilidade carregada na vez anterior (já foi paga).
                    power = preview;
                    current.ChargingPowerId = null;
                }
                else if (roll.AbilityId is not null && !weapon)
                {
                    power = UsePower(room, combat!, current, actor, roll.AbilityId, changedAccounts, roll.ExtraEa);
                    if (!power.IsAttack)
                    {
                        throw new HubException("INVALID_ROLL");
                    }
                    if (power.Charge && current.MasterSide)
                    {
                        // Carga: anuncia agora e solta na próxima vez do chefe.
                        current.ChargingPowerId = power.Id;
                        combat!.LastEvent = new CombatEvent("charging", current.Id, null, null) { AbilityName = power.Name };
                        EndAction(combat, room);
                        return true;
                    }
                }
                if (current.Phase == 2 && current.Phase2 is { } phase)
                {
                    total += phase.AttackBonus;
                }
                CountNatural(current, roll);
                if (power is { IsArea: true })
                {
                    StartAreaAttack(room, combat!, current, areaTargets, power, total, NaturalD20(roll));
                }
                else
                {
                    StartAttack(room, combat!, current, target!, type, statusIds, power, weapon, total, NaturalD20(roll));
                }
                return true;
            }
            case "reflex":
            {
                if (combat!.Phase == "turns" && combat.Step == "areaDefense")
                {
                    // Área: cada alvo rola a própria defesa contra a DT.
                    var pending = combat.AreaTargets.Where(area => area.Fraction is null).Select(area => FindFighter(combat, area.Id)).Where(fighter => Controls(actor, fighter)).ToList();
                    var defender = pending.FirstOrDefault(fighter => fighter.Id == (roll.SeatFighterId ?? roll.EffectTargetId)) ?? pending.FirstOrDefault()
                        ?? throw new HubException("NOT_YOUR_TURN");
                    CountNatural(defender, roll);
                    ResolveAreaDefense(room, combat, defender, total, NaturalD20(roll));
                    return true;
                }
                if (combat.Phase != "turns" || combat.Step != "reflex" || combat.TargetId is null)
                {
                    throw new HubException("WRONG_STEP");
                }
                var target = FindFighter(combat, combat.TargetId);
                if (!Controls(actor, target))
                {
                    throw new HubException("NOT_YOUR_TURN");
                }
                CountNatural(target, roll);
                ResolveDefense(room, combat, target, total, NaturalD20(roll));
                return true;
            }
            case "damage":
            {
                var current = combat!.Current;
                if (combat.Step == "counter" && current is not null && combat.CounterId is not null)
                {
                    // Contra-ataque garantido: quem defendeu com crítico rola o dano no atacante.
                    var counter = FindFighter(combat, combat.CounterId);
                    if (!Controls(actor, counter))
                    {
                        return false;
                    }
                    ApplyCounter(room, combat, counter, DamageTypes.Contains(roll.DamageType) ? roll.DamageType! : "physical", total);
                    return true;
                }
                if (combat.Step != "damage" || current is null || !Controls(actor, current) || (combat.TargetId is null && !combat.IsArea))
                {
                    // Dano fora do passo certo: só uma rolagem, sem efeito.
                    return false;
                }
                if (combat.DualDice is { } weaponDice)
                {
                    // Duas armas: 3/4 só do dano das armas; o imbuimento (dados do fim) fica inteiro.
                    var dice = (roll.Dice ?? Array.Empty<RollDie>()).Where(die => die.Used).ToList();
                    var imbue = dice.Count > weaponDice ? (int)Math.Floor(dice.Skip(weaponDice).Sum(die => die.Value)) : 0;
                    total = Math.Max(0, total - imbue) * EquipRules.DualNum / EquipRules.DualDen + imbue;
                }
                ApplyAttackDamage(room, combat, combat.IsArea ? null : FindFighter(combat, combat.TargetId), total);
                return true;
            }
            case "medicine":
            {
                var current = RequireTurn(combat!, actor, "act");
                var target = combat!.TargetId is null ? throw new HubException("CHOOSE_TARGET") : FindFighter(combat, combat.TargetId);
                if (target.LocalHp || target.Dead || !IsDown(room, target))
                {
                    throw new HubException("TARGET_UNAVAILABLE");
                }
                total += SkillBuff(current, "medicina");
                var hp = HpOf(room, target);
                var dt = RescueDt(hp);
                var natural = roll.Dice?.FirstOrDefault(die => die.Sides == 20 && die.Used)?.Natural;
                CountNatural(current, roll);
                target.Helped = true;
                if (total >= dt || natural == 20)
                {
                    var critical = natural == 20;
                    SetHp(room, target, (_, max) => critical ? Math.Max(1, (int)Math.Ceiling(max / 2.0)) : 1);
                    target.Chances = 3;
                    target.LastChance = false;
                    current.Stats.Rescues++;
                    combat.LastEvent = new CombatEvent(critical ? "rescuedCritical" : "rescued", current.Id, target.Id, total);
                }
                else
                {
                    LoseChances(target, natural == 1 ? 2 : 1);
                    combat.LastEvent = new CombatEvent(target.Dead ? "died" : natural == 1 ? "rescueFumble" : "rescueFailed", current.Id, target.Id, total);
                }
                if (TryAccount(room, target) is { } accountId)
                {
                    changedAccounts.Add(accountId);
                }
                EndAction(combat, room);
                return true;
            }
            case "recovery":
            {
                // Poção em combate: só na sua vez, uma por turno, sem gastar a vez.
                var current = combat!.Current;
                if (current is null || !Controls(actor, current))
                {
                    throw new HubException("NOT_YOUR_TURN");
                }
                if (current.PotionUsed)
                {
                    throw new HubException("POTION_USED");
                }
                current.PotionUsed = true;
                combat.StepEndsUtc = combat.TurnDeadline();
                return true;
            }
        }
        return false;
    }

    // Dano de mana e poção em combate passam por aqui antes de mexer na ficha.
    private static void CheckCombatPotion(RoomState room, PlayerState actor)
    {
        var combat = room.Combat;
        if (combat is { Phase: "turns", Paused: false })
        {
            var current = combat.Current;
            if (current is null || !Controls(actor, current))
            {
                throw new HubException("NOT_YOUR_TURN");
            }
            if (current.PotionUsed)
            {
                throw new HubException("POTION_USED");
            }
        }
    }

    // Habilidade da ficha ou item usável (id "item" + id do item), para ver antes de usar.
    private static Power? SheetPower(Sheet sheet, string powerId) =>
        powerId == DualId ? DualPower(sheet)
        : powerId.StartsWith("item", StringComparison.Ordinal)
            ? sheet.Items.FirstOrDefault(item => "item" + item.Id == powerId) is { Usable: true } item && (item.Category != "weapon" || EquipRules.Wielded(item))
                ? ItemPowers(new[] { item }, sheet.SkillTest, sheet.Items).First() : null
            : sheet.Powers.FirstOrDefault(candidate => candidate.Id == powerId);

    // Ataque duplo (duas armas leves): um teste (o da arma da mão principal) e o dano das duas
    // juntas; o servidor tira 1/4 só do dano das armas na hora do dano.
    private static Power? DualPower(Sheet sheet) => EquipRules.DualPair(sheet.Items) is var (main, off)
        ? new Power
        {
            Id = DualId,
            Name = Sheet.Clean($"{main.Name} + {off.Name}", 60),
            Kind = main.DamageType,
            Notation = main.Notation + "+" + off.Notation,
            Skill = AbismoRules.WeaponSkill(main.Form, main.Attribute, sheet.SkillTest),
            StatusIds = main.StatusIds.Concat(off.StatusIds).Distinct().Take(6).ToList(),
        }
        : null;

    // ---------- regras ----------

    public static int RescueDt(int hp) => 18 + Math.Abs(Math.Min(0, hp)) / 5;

    private static void LoseChances(Fighter fighter, int amount)
    {
        if (fighter.LastChance)
        {
            fighter.Dead = true;
            return;
        }
        fighter.Chances -= amount;
        if (fighter.Chances <= 0)
        {
            fighter.Chances = 0;
            fighter.LastChance = true;
        }
    }

    // Passa a vez: pula mortos, chefes derrotados e caídos (que perdem uma chance se
    // ninguém tentou salvá-los desde a vez anterior deles).
    private static void Advance(CombatState combat, RoomState? room, bool tick = true)
    {
        combat.LastTicks.Clear();
        combat.StatusApplied = false;
        // Fim do turno de quem estava na vez: dano dos status.
        if (tick && room is not null && combat.Phase == "turns" && combat.Current is { Dead: false } outgoing)
        {
            TickStatuses(room, combat, outgoing);
            TickBuffs(outgoing);
            // Provocar conta os turnos de quem foi provocado.
            if (outgoing.TauntedById is not null && --outgoing.TauntTurnsLeft <= 0)
            {
                outgoing.TauntedById = null;
                outgoing.TauntTurnsLeft = 0;
            }
        }
        if (room is not null)
        {
            // Quem saiu da sala, summons mortos e summons de quem saiu.
            RemoveFighters(combat, fighter => (fighter.PlayerId is not null && !room.Players.ContainsKey(fighter.PlayerId))
                || (fighter.IsSummon && (fighter.Dead || !combat.Fighters.Any(owner => owner.Id == fighter.OwnerId))));
        }
        combat.ResetAction();
        combat.AutoNextUtc = DateTime.UtcNow + AutoDelay;
        if (combat.Fighters.Count == 0)
        {
            combat.TurnIndex = 0;
            return;
        }
        for (var steps = 0; steps < combat.Fighters.Count * 2; steps++)
        {
            combat.TurnIndex++;
            if (combat.TurnIndex >= combat.Fighters.Count)
            {
                combat.TurnIndex = 0;
                combat.Round++;
                if (room is not null)
                {
                    NewRound(room, combat);
                }
                if (combat.Fighters.Count == 0)
                {
                    return;
                }
            }
            var fighter = combat.Fighters[combat.TurnIndex];
            if (fighter.Dead || (fighter.LocalHp && fighter.Hp <= 0))
            {
                continue;
            }
            // Summons de jogador não têm vez (batem junto com o dono); os do chefe só jogam a
            // partir da rodada seguinte à que nasceram. Os status deles contam mesmo assim.
            if (fighter.IsSummon && (!fighter.IsBoss || fighter.SummonedRound >= combat.Round))
            {
                if (room is not null && !fighter.IsBoss && steps < combat.Fighters.Count)
                {
                    TickStatuses(room, combat, fighter);
                }
                continue;
            }
            if (room is not null && IsDown(room, fighter))
            {
                // Caído também sofre os status no fim do turno (que ele perde).
                TickStatuses(room, combat, fighter);
                if (fighter.PenaltyArmed && !fighter.Helped)
                {
                    LoseChances(fighter, 1);
                    combat.LastEvent = new CombatEvent(fighter.Dead ? "died" : "bleeding", null, fighter.Id, null);
                }
                fighter.PenaltyArmed = true;
                fighter.Helped = false;
                continue;
            }
            // Atordoado ou dormindo: perde esta vez (os status contam o turno normalmente).
            if (room is not null && (HasCondition(fighter, "atordoado") || Asleep(fighter)))
            {
                var asleep = Asleep(fighter);
                TickStatuses(room, combat, fighter);
                TickBuffs(fighter);
                combat.LastEvent = new CombatEvent(asleep ? "asleep" : "stunned", null, fighter.Id, null);
                continue;
            }
            fighter.PotionUsed = false;
            fighter.MoveUsed = false;
            fighter.ReactionCooldown = Math.Max(0, fighter.ReactionCooldown - 1);
            StartPowerTurn(fighter);
            fighter.ActionsLeft = Math.Max(1, fighter.Actions) + ExtraActions(fighter);
            // Lento: só 1 ação por turno.
            if (HasCondition(fighter, "lento"))
            {
                fighter.ActionsLeft = 1;
            }
            combat.StepEndsUtc = combat.TurnDeadline();
            return;
        }
        combat.StepEndsUtc = combat.TurnDeadline();
    }

    private static async Task CombatTick()
    {
        var updates = new List<(string Code, (CombatView? Public, CombatView? Master, string? MasterConnection) Views)>();
        var finished = new List<(string Code, ChatMessage? Summary)>();
        var changed = new List<string>();
        lock (RoomsLock)
        {
            var now = DateTime.UtcNow;
            foreach (var (code, room) in Rooms)
            {
                var combat = room.Combat;
                if (combat is null)
                {
                    continue;
                }
                // Todos os inimigos caíram: o combate termina sozinho em 30 s (se o mestre não encerrar).
                if (combat.Phase == "turns" && combat.Fighters.Any(fighter => fighter.IsBoss && !fighter.IsSummon))
                {
                    var enemiesStanding = combat.Fighters.Any(fighter => fighter.IsBoss && !fighter.Dead && fighter.Hp > 0);
                    if (enemiesStanding)
                    {
                        combat.AutoEndUtc = null;
                    }
                    else if (combat.AutoEndUtc is null)
                    {
                        combat.AutoEndUtc = now + AutoEndDelay;
                        combat.LastEvent = new CombatEvent("victory", null, null, (int)AutoEndDelay.TotalSeconds);
                        updates.Add((code, CombatViews(room)));
                        continue;
                    }
                    else if (now >= combat.AutoEndUtc)
                    {
                        var summary = FinishCombat(room, room.Players.Values.FirstOrDefault(player => player.IsMaster));
                        finished.Add((code, summary));
                        continue;
                    }
                }
                // Chefes automáticos jogam sozinhos (com um respiro entre os passos).
                var snapshot = TakeSnapshot(room);
                if (AutoStep(room, combat, now))
                {
                    CommitSnapshot(room, snapshot);
                    updates.Add((code, CombatViews(room)));
                    changed.AddRange(combat.ChangedAccounts);
                    combat.ChangedAccounts.Clear();
                    continue;
                }
                if (combat.Paused || combat.Phase != "turns" || now < combat.StepEndsUtc)
                {
                    continue;
                }
                var current = combat.Current;
                snapshot = TakeSnapshot(room);
                if (combat.Step == "reflex" && current is not null && combat.TargetId is not null)
                {
                    // O alvo não reagiu a tempo: o ataque entra.
                    ForfeitDefense(room, combat, "hitTimeout");
                }
                else if (combat.Step == "areaDefense" && current is not null)
                {
                    // Área: quem não rolou a tempo leva o dano inteiro.
                    ForfeitAreaDefense(room, combat, "areaTimeout");
                }
                else if (combat.Step == "counter")
                {
                    // Quem ia contra-atacar não rolou a tempo: perde o contra-ataque.
                    combat.LastEvent = new CombatEvent("counterTimeout", combat.CounterId, current?.Id, null);
                    EndAction(combat, room);
                }
                else
                {
                    combat.LastEvent = new CombatEvent("timeout", current?.Id, null, null);
                    Advance(combat, room);
                }
                CommitSnapshot(room, snapshot);
                updates.Add((code, CombatViews(room)));
                changed.AddRange(combat.ChangedAccounts);
                combat.ChangedAccounts.Clear();
            }
        }
        if (sharedHub is null)
        {
            return;
        }
        foreach (var (code, views) in updates)
        {
            await SendCombat(sharedHub.Clients, code, views);
        }
        foreach (var (code, summary) in finished)
        {
            await sharedHub.Clients.Group(code).SendAsync("CombatUpdated", (CombatView?)null);
            if (summary is not null)
            {
                await sharedHub.Clients.Group(code).SendAsync("ChatMessage", summary);
            }
        }
        foreach (var accountId in changed.Distinct())
        {
            await NotifyAccountChanged(sharedHub, accountId);
        }
    }

    private static bool Controls(PlayerState actor, Fighter fighter) =>
        fighter.MasterSide ? actor.IsMaster : fighter.IsSummon ? fighter.OwnerPlayerId == actor.Id : fighter.PlayerId == actor.Id;

    private static Fighter RequireTurn(CombatState combat, PlayerState actor, string step)
    {
        if (combat.Phase != "turns")
        {
            throw new HubException("WRONG_STEP");
        }
        var current = combat.Current ?? throw new HubException("NOT_YOUR_TURN");
        if (!Controls(actor, current))
        {
            throw new HubException("NOT_YOUR_TURN");
        }
        if (combat.Step != step)
        {
            throw new HubException("WRONG_STEP");
        }
        return current;
    }

    private static Fighter FindFighter(CombatState? combat, string? fighterId) =>
        combat?.Fighters.FirstOrDefault(fighter => fighter.Id == fighterId) ?? throw new HubException("TARGET_UNAVAILABLE");

    private static string? TryAccount(RoomState room, Fighter fighter) =>
        fighter.PlayerId is not null && room.Players.TryGetValue(fighter.PlayerId, out var player) ? player.AccountId : null;

    private static int HpOf(RoomState room, Fighter fighter) =>
        fighter.LocalHp ? fighter.Hp : TryAccount(room, fighter) is { } accountId ? AccountStore.Instance.Status(accountId)?.Hp ?? 0 : 0;

    private static int MaxHpOf(RoomState room, Fighter fighter) =>
        fighter.LocalHp ? fighter.HpMax : TryAccount(room, fighter) is { } accountId ? AccountStore.Instance.Status(accountId)?.HpMax ?? 0 : 0;

    private static bool IsDown(RoomState room, Fighter fighter) =>
        !fighter.LocalHp && TryAccount(room, fighter) is { } accountId
        && AccountStore.Instance.Status(accountId) is { HpMax: > 0 } status && status.Hp <= 0;

    private static void SetHp(RoomState room, Fighter fighter, Func<int, int, int> change)
    {
        if (fighter.LocalHp)
        {
            fighter.Hp = Math.Clamp(change(fighter.Hp, fighter.HpMax), Sheet.MinHp, fighter.HpMax);
        }
        else if (TryAccount(room, fighter) is { } accountId)
        {
            AccountStore.Instance.ChangeStatus(accountId, null, "hp", change);
        }
    }

    private static int ResistanceOf(RoomState room, Fighter fighter, string type)
    {
        var resist = fighter.LocalHp ? fighter.Resist
            : TryAccount(room, fighter) is { } accountId ? AccountStore.Instance.ReadActive(accountId, sheet => sheet.TotalResist()) : null;
        return type switch
        {
            "magic" => resist?.Magic ?? 0,
            "pierce" => resist?.Pierce ?? 0,
            _ => resist?.Physical ?? 0,
        };
    }

    // ---------- envio ----------

    // Visão para todos (forMaster = false) ou para o mestre (com os detalhes dos chefes).
    private static (CombatView? Public, CombatView? Master, string? MasterConnection) CombatViews(RoomState room) =>
        (ViewOf(room), ViewOf(room, true), room.Players.Values.FirstOrDefault(player => player.IsMaster)?.ConnectionId);

    private static async Task SendCombat(IHubClients clients, string code, (CombatView? Public, CombatView? Master, string? MasterConnection) views)
    {
        // Rolagens que o servidor fez pelo chefe automático: vão antes, para os dados
        // aparecerem na mesa do chefe junto com o que aconteceu.
        SharedRoll[] pending;
        ChestView? chest = null;
        RoomRoster? roster = null;
        lock (RoomsLock)
        {
            pending = Rooms.TryGetValue(code, out var room) ? room.PendingRolls.ToArray() : Array.Empty<SharedRoll>();
            room?.PendingRolls.Clear();
            // Loot que caiu nesta ação: o baú vai junto.
            if (room is { ChestDirty: true })
            {
                room.ChestDirty = false;
                chest = ChestOf(room);
            }
            // Fragmentos do drop: as fichas mudaram (a barra e a ficha aberta recarregam).
            if (room is { RosterDirty: true })
            {
                room.RosterDirty = false;
                roster = CreateRosterFor(code, room);
            }
        }
        if (roster is not null)
        {
            await clients.Group(code).SendAsync("RoomUpdated", roster);
        }
        foreach (var roll in pending)
        {
            await clients.Group(code).SendAsync("ReceiveRoll", roll);
        }
        if (chest is not null)
        {
            await clients.Group(code).SendAsync("ChestUpdated", chest);
        }
        if (views.MasterConnection is { } master)
        {
            await clients.Client(master).SendAsync("CombatUpdated", views.Master);
            await clients.GroupExcept(code, new[] { master }).SendAsync("CombatUpdated", views.Public);
            return;
        }
        await clients.Group(code).SendAsync("CombatUpdated", views.Public);
    }

    private static CombatView? ViewOf(RoomState room, bool forMaster = false)
    {
        var combat = room.Combat;
        if (combat is null)
        {
            return null;
        }
        var fighters = combat.Fighters.Select(fighter =>
        {
            PlayerState? player = null;
            if (fighter.PlayerId is not null)
            {
                room.Players.TryGetValue(fighter.PlayerId, out player);
            }
            var status = player?.AccountId is { } accountId ? AccountStore.Instance.Status(accountId) : null;
            var hp = fighter.LocalHp ? fighter.Hp : status?.Hp ?? 0;
            var down = IsDown(room, fighter);
            var reflex = fighter.LocalHp ? fighter.ReflexBonus
                : player?.AccountId is { } id ? AccountStore.Instance.ReadActive(id, sheet => sheet.ReflexTest()) : 0;
            var shownName = fighter.LocalHp ? fighter.Name : player is null ? "?" : string.IsNullOrEmpty(player.CharacterName) ? player.Name : player.CharacterName;
            combat.Names[fighter.Id] = shownName;
            var medicine = !fighter.LocalHp && player?.AccountId is { } medicId ? AccountStore.Instance.ReadActive(medicId, sheet => sheet.MedicineTest()) : 0;
            return new FighterView(
                fighter.Id,
                fighter.PlayerId,
                fighter.LocalHp ? fighter.Name : player is null ? "?" : string.IsNullOrEmpty(player.CharacterName) ? player.Name : player.CharacterName,
                fighter.IsBoss,
                fighter.Initiative,
                hp,
                fighter.LocalHp ? fighter.HpMax : status?.HpMax ?? 0,
                down,
                fighter.LocalHp && fighter.Hp <= 0,
                fighter.Chances,
                fighter.LastChance,
                fighter.Dead,
                down ? RescueDt(hp) : null,
                fighter.PotionUsed,
                reflex,
                medicine,
                fighter.Statuses.Select(effect => new StatusView(effect.Id, effect.Stacks, effect.TurnsLeft)).ToArray(),
                new Dictionary<string, int>(fighter.PowerUses),
                new Dictionary<string, int>(fighter.PowerCooldowns),
                forMaster && fighter.MasterSide ? BossDetails(fighter) : null,
                fighter.TauntedById,
                fighter.TauntTurnsLeft,
                fighter.IsSummon ? new SummonView(fighter.OwnerId, fighter.SummonType, fighter.RoundsLeft, fighter.Ea, fighter.EaMax) : null,
                fighter.Phase,
                fighter.ChargingPowerId is { } charging ? fighter.Powers.FirstOrDefault(power => power.Id == charging)?.Name : null,
                fighter.IsNpc,
                fighter.Category,
                fighter.Buffs.Select(buff => new BuffView(buff.Name, buff.Skill, buff.Bonus, buff.Damage, buff.Actions, buff.TurnsLeft, buff.Dice, buff.Element)).ToArray(),
                fighter.ActionsLeft,
                Math.Max(1, fighter.Actions) + ExtraActions(fighter),
                fighter.MoveUsed,
                fighter.ReactionCooldown == 0,
                fighter.LocalHp ? fighter.Resist : player?.AccountId is { } resistId ? AccountStore.Instance.ReadActive(resistId, sheet => sheet.TotalResist()) : null,
                fighter.RaceUsed.Count > 0 ? fighter.RaceUsed.ToArray() : null);
        }).ToArray();
        return new CombatView(
            combat.Phase,
            combat.Paused,
            combat.Round,
            combat.Phase == "turns" ? combat.Current?.Id : null,
            combat.Step,
            combat.TargetId,
            combat.AttackTotal,
            combat.Phase == "turns" && combat.StepEndsUtc < CombatState.Never.AddYears(-1)
                ? new DateTimeOffset(combat.Paused ? DateTime.UtcNow + (combat.PausedRemaining ?? TimeSpan.Zero) : combat.StepEndsUtc).ToUnixTimeMilliseconds()
                : 0,
            fighters,
            combat.LastEvent,
            combat.LastTicks.ToArray(),
            combat.StatusApplied,
            combat.AttackType,
            combat.Critical,
            combat.PendingStatusIds.ToArray(),
            combat.AbilityName,
            combat.AbilityNotation,
            combat.CounterId,
            combat.DefenseSkill,
            combat.AreaTargets.Select(target => new AreaTargetView(target.Id, target.Fraction, target.Defense)).ToArray(),
            combat.ChosenTargets.ToArray(),
            combat.Log.ToArray(),
            new Dictionary<string, string>(combat.Names),
            combat.AutoEndUtc is { } autoEnd ? new DateTimeOffset(autoEnd).ToUnixTimeMilliseconds() : 0,
            combat.TurnSeconds,
            combat.DefenseSeconds,
            forMaster ? room.Undo.LastOrDefault()?.Event : null,
            forMaster ? room.Undo.Count : 0);
    }

    private async Task MasterCombat(Action<RoomState, CombatState?> change)
    {
        var (code, playerId) = CurrentSeat();
        (CombatView? Public, CombatView? Master, string? MasterConnection) views;
        string[] changed;
        lock (RoomsLock)
        {
            if (!Rooms.TryGetValue(code, out var room) || !room.Players.TryGetValue(playerId, out var actor)
                || actor.ConnectionId != Context.ConnectionId)
            {
                throw new HubException("NOT_IN_ROOM");
            }
            if (!actor.IsMaster)
            {
                throw new HubException("MASTER_ONLY");
            }
            var snapshot = TakeSnapshot(room);
            change(room, room.Combat);
            CommitSnapshot(room, snapshot);
            room.LastActivityUtc = DateTime.UtcNow;
            views = CombatViews(room);
            changed = room.Combat?.ChangedAccounts.ToArray() ?? Array.Empty<string>();
            room.Combat?.ChangedAccounts.Clear();
        }
        await SendCombat(hubContext.Clients, code, views);
        foreach (var accountId in changed)
        {
            await NotifyAccountChanged(hubContext, accountId);
        }
    }

    private async Task TurnAction(Action<RoomState, CombatState, Fighter, PlayerState> change, bool allowMaster = false)
    {
        var (code, playerId) = CurrentSeat();
        (CombatView? Public, CombatView? Master, string? MasterConnection) views;
        string[] changed;
        lock (RoomsLock)
        {
            if (!Rooms.TryGetValue(code, out var room) || !room.Players.TryGetValue(playerId, out var actor)
                || actor.ConnectionId != Context.ConnectionId)
            {
                throw new HubException("NOT_IN_ROOM");
            }
            var combat = room.Combat;
            if (combat is null || combat.Phase != "turns" || combat.Paused)
            {
                throw new HubException("NO_COMBAT");
            }
            var current = combat.Current ?? throw new HubException("NOT_YOUR_TURN");
            if (!Controls(actor, current) && !(allowMaster && actor.IsMaster))
            {
                throw new HubException("NOT_YOUR_TURN");
            }
            var snapshot = TakeSnapshot(room);
            change(room, combat, current, actor);
            CommitSnapshot(room, snapshot);
            views = CombatViews(room);
            changed = combat.ChangedAccounts.ToArray();
            combat.ChangedAccounts.Clear();
        }
        await SendCombat(hubContext.Clients, code, views);
        foreach (var accountId in changed)
        {
            await NotifyAccountChanged(hubContext, accountId);
        }
    }

    private sealed class CombatState
    {
        public const int MaxLog = 80;

        public string Phase { get; set; } = "initiative";
        public bool Paused { get; set; }
        public TimeSpan? PausedRemaining { get; set; }
        public int Round { get; set; }
        public int TurnIndex { get; set; }
        public List<Fighter> Fighters { get; set; } = new();
        public string Step { get; set; } = "act";
        public string? TargetId { get; set; }
        public int AttackTotal { get; set; }
        public DateTime StepEndsUtc { get; set; }
        // Toda mudança do último evento entra no registro da rodada.
        private CombatEvent? lastEvent;
        public CombatEvent? LastEvent
        {
            get => lastEvent;
            set
            {
                lastEvent = value;
                if (value is not null)
                {
                    AddLog(value);
                    // O que aconteceu por causa deste evento (ex.: Fragmentos do chefe que caiu) vem depois dele.
                    foreach (var note in PendingNotes)
                    {
                        AddLog(note);
                    }
                    PendingNotes.Clear();
                }
            }
        }
        public List<LogEntry> Log { get; private set; } = new();
        // Nome de todo mundo que já passou pelo combate (o registro cita summons que já sumiram).
        public Dictionary<string, string> Names { get; private set; } = new(StringComparer.Ordinal);
        public List<StatusTick> LastTicks { get; private set; } = new();
        // Quem acertou já aplicou o status desta ação.
        public bool StatusApplied { get; set; }
        // Ataque em andamento: tipo, crítico (20 natural), status que entram junto com o dano,
        // habilidade usada e quem contra-ataca (crítico na defesa).
        public string AttackType { get; set; } = "physical";
        public bool Critical { get; set; }
        public List<string> PendingStatusIds { get; set; } = new();
        public int PendingTauntTurns { get; set; } = 1;
        public string? AbilityName { get; set; }
        public string? AbilityNotation { get; set; }
        // Ataque duplo: quantos dados do começo da rolagem de dano são das armas (o resto é
        // imbuimento, que fica inteiro). null = ataque normal.
        public int? DualDice { get; set; }
        public string? CounterId { get; set; }
        // Teste que o alvo rola contra (null = Reflexos), vindo da habilidade usada.
        public string? DefenseSkill { get; set; }
        // Ataque com a arma do chefe: dano fixo, sem rolagem.
        public int? FixedDamage { get; set; }
        // Ataque em área: cada alvo e quanto do dano leva (null = ainda não rolou a defesa).
        public List<AreaTarget> AreaTargets { get; private set; } = new();
        // Alvos marcados para uma habilidade de área de vários alvos (antes de rolar).
        public List<string> ChosenTargets { get; private set; } = new();
        // Chefe automático: quando ele faz o próximo passo (dá tempo de todos acompanharem).
        public DateTime AutoNextUtc { get; set; }
        // Tempo da vez e da defesa (segundos; 0 = sem limite), vindos da mesa.
        public int TurnSeconds { get; set; } = 60;
        public int DefenseSeconds { get; set; } = 60;
        public static readonly DateTime Never = new(9000, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        public DateTime TurnDeadline() => TurnSeconds <= 0 ? Never : DateTime.UtcNow.AddSeconds(TurnSeconds);
        public DateTime DefenseDeadline() => DefenseSeconds <= 0 ? Never : DateTime.UtcNow.AddSeconds(DefenseSeconds);
        // Contra-ataque: até 30 s (ou menos, se a defesa tiver menos tempo).
        public DateTime ReactionDeadline() => DefenseSeconds <= 0 ? Never : DateTime.UtcNow.AddSeconds(Math.Min(30, DefenseSeconds));
        // Todos os inimigos caíram: quando o combate termina sozinho.
        public DateTime? AutoEndUtc { get; set; }
        public HashSet<string> ChangedAccounts { get; private set; } = new(StringComparer.Ordinal);
        public Fighter? Current => TurnIndex >= 0 && TurnIndex < Fighters.Count ? Fighters[TurnIndex] : null;
        public bool IsArea => AreaTargets.Count > 0;

        // Cópia completa para o "Desfazer" (os lutadores e as listas também são copiados).
        public CombatState Clone()
        {
            var copy = (CombatState)MemberwiseClone();
            copy.Fighters = Fighters.Select(fighter => fighter.Clone()).ToList();
            copy.Log = Log.ToList();
            copy.PendingNotes = PendingNotes.ToList();
            copy.Names = new Dictionary<string, string>(Names, StringComparer.Ordinal);
            copy.LastTicks = LastTicks.ToList();
            copy.PendingStatusIds = PendingStatusIds.ToList();
            copy.AreaTargets = AreaTargets.Select(area => new AreaTarget { Id = area.Id, Fraction = area.Fraction, Defense = area.Defense, Damage = area.Damage }).ToList();
            copy.ChosenTargets = ChosenTargets.ToList();
            copy.ChangedAccounts = new HashSet<string>(StringComparer.Ordinal);
            return copy;
        }

        // Só no registro, sem trocar o último evento (ex.: drop de Fragmento junto com o dano).
        public void Note(CombatEvent value) => AddLog(value);

        // Linha do registro que entra logo depois do próximo evento.
        public List<CombatEvent> PendingNotes { get; private set; } = new();

        // O mesmo evento atualizado (ex.: dano e depois o status) troca a última linha.
        private void AddLog(CombatEvent value)
        {
            if (Log.Count > 0 && Log[^1] is { } last && last.Round == Round && last.Event.Type == value.Type
                && last.Event.ActorId == value.ActorId && last.Event.TargetId == value.TargetId
                && last.Event.StatusId == value.StatusId && last.Event.Value == value.Value)
            {
                Log[^1] = new LogEntry(Round, value);
                return;
            }
            Log.Add(new LogEntry(Round, value));
            if (Log.Count > MaxLog)
            {
                Log.RemoveAt(0);
            }
        }

        // Limpa o que era da ação que terminou.
        public void ResetAction()
        {
            Step = "act";
            TargetId = null;
            AttackTotal = 0;
            AttackType = "physical";
            Critical = false;
            PendingStatusIds = new List<string>();
            PendingTauntTurns = 1;
            AbilityName = null;
            AbilityNotation = null;
            DualDice = null;
            CounterId = null;
            FixedDamage = null;
            DefenseSkill = null;
            StatusApplied = false;
            AreaTargets.Clear();
            ChosenTargets.Clear();
        }
    }

    private sealed class AreaTarget
    {
        public string Id { get; init; } = string.Empty;
        // 1 = dano inteiro (e os status), 0,5 = passou na DT, 0,25 = 20 natural.
        public double? Fraction { get; set; }
        public int? Defense { get; set; }
        public int Damage { get; set; }
    }

    private sealed class Fighter
    {
        public string Id { get; init; } = string.Empty;
        public string? PlayerId { get; init; }
        public string Name { get; set; } = string.Empty;
        public bool IsBoss { get; init; }
        // NPC: ficha do Escudo (como a do chefe) do lado dos jogadores, controlada pelo mestre.
        public bool IsNpc { get; init; }
        // Chefe, inimigo ou NPC: o mestre controla e os valores ficam no combate.
        public bool MasterSide => IsBoss || IsNpc;
        // Mesmo modelo várias vezes no combate: " 2", " 3"...
        public string NameSuffix { get; set; } = string.Empty;
        // Aba do Escudo de onde veio: "boss", "enemy" ou "npc" (só muda a etiqueta da mesa).
        public string Category { get; set; } = "boss";
        // Inventário: quanto tinha (do modelo) e quanto já gastou de cada item.
        public Dictionary<string, int> ItemStock { get; set; } = new(StringComparer.Ordinal);
        public Dictionary<string, int> ItemsUsed { get; private set; } = new(StringComparer.Ordinal);
        // Buffs ativos (bônus de perícia, dano e ações a mais, por alguns turnos).
        public List<ActiveBuff> Buffs { get; private set; } = new();
        // Inventário do modelo (o que sobrar cai no baú quando ele é derrotado).
        public List<InventoryItem> Inventory { get; set; } = new();
        public bool LootDropped { get; set; }
        // Recompensa ao cair (do modelo do Escudo ou posta pelo mestre no combate).
        public List<InventoryItem> Drops { get; set; } = new();
        public int Fragments { get; set; }
        public int DragonFragments { get; set; }
        // Passivas da raça usadas neste combate (índice na lista da raça).
        public HashSet<int> RaceUsed { get; private set; } = new();
        public int ItemsLeft(string itemId) => Math.Max(0, ItemStock.GetValueOrDefault(itemId) - ItemsUsed.GetValueOrDefault(itemId));
        // Summon: de quem é (lutador e, se for de jogador, o jogador), tipo, rodadas que
        // faltam (Invocação), rodada em que nasceu (só ataca a partir da próxima), bônus de
        // ataque e habilidades próprias.
        public bool IsSummon { get; init; }
        public string? OwnerId { get; init; }
        public string? OwnerPlayerId { get; init; }
        public string SummonType { get; init; } = "companion";
        public int? RoundsLeft { get; set; }
        public int SummonedRound { get; init; }
        public int AttackBonus { get; set; }
        public List<SummonAbility> SummonAbilities { get; set; } = new();
        public bool LocalHp => IsBoss || IsNpc || IsSummon;
        // Chefe: fase (1 ou 2), a segunda fase do modelo e a habilidade sendo carregada.
        public int Phase { get; set; } = 1;
        public BossPhase? Phase2 { get; set; }
        public string? ChargingPowerId { get; set; }
        public int? Initiative { get; set; }
        // 20 natural na iniciativa vai primeiro; 1 natural vai por último.
        public int? InitiativeNatural { get; set; }
        public int Hp { get; set; }
        public int HpMax { get; set; }
        public int ReflexBonus { get; set; }
        public Resistances Resist { get; set; } = new();
        // Chefe: modelo de origem (para editar ao vivo), EA, ações por turno, arma,
        // perícias, habilidades e o modo automático.
        public string? TemplateId { get; init; }
        public int Ea { get; set; }
        public int EaMax { get; set; }
        public int Actions { get; set; } = 1;
        public int ActionsLeft { get; set; } = 1;
        public string WeaponName { get; set; } = string.Empty;
        public int WeaponDamage { get; set; }
        public string WeaponDice { get; set; } = string.Empty;
        public HashSet<string> Immunities { get; set; } = new(StringComparer.Ordinal);
        public List<string> WeaponStatusIds { get; set; } = new();
        public int WeaponTauntTurns { get; set; } = 1;
        public string WeaponType { get; set; } = "physical";
        // Provocado: precisa atacar quem provocou, por alguns turnos dele.
        public string? TauntedById { get; set; }
        public int TauntTurnsLeft { get; set; }
        // Dano que cada um causou nele (modo "focar quem causou mais dano").
        public Dictionary<string, int> DamageFrom { get; private set; } = new(StringComparer.Ordinal);
        public Dictionary<string, int> Skills { get; set; } = new(StringComparer.Ordinal);
        public List<Power> Powers { get; set; } = new();
        public Dictionary<string, int> PowerTotalUses { get; private set; } = new(StringComparer.Ordinal);
        public bool Auto { get; set; }
        public string Targeting { get; set; } = "random";
        // Ação Simples do turno (poção, remédio, sacar, interagir): uma por turno.
        public bool PotionUsed { get; set; }
        // Movimento do turno (só marca; a distância é da ficha).
        public bool MoveUsed { get; set; }
        // Reação: uma a cada dois turnos próprios. Usada, fica 2; cada turno dele tira 1;
        // em 0 está disponível (fica fora o turno seguinte e volta no outro).
        public int ReactionCooldown { get; set; }
        public int Chances { get; set; } = 3;
        public bool LastChance { get; set; }
        public bool Dead { get; set; }
        // Caído: perde uma chance na vez dele se ninguém tentou salvar desde a vez anterior.
        public bool Helped { get; set; }
        public bool PenaltyArmed { get; set; }
        public List<StatusEffect> Statuses { get; private set; } = new();
        public FighterStats Stats { get; private set; } = new();
        // Habilidades: usos neste turno e turnos de recarga que faltam.
        public Dictionary<string, int> PowerUses { get; private set; } = new(StringComparer.Ordinal);
        public Dictionary<string, int> PowerCooldowns { get; private set; } = new(StringComparer.Ordinal);

        // Cópia completa para o "Desfazer". O que só é trocado inteiro (perícias,
        // habilidades, modelo) pode ser compartilhado; o que muda no combate é copiado.
        public Fighter Clone()
        {
            var copy = (Fighter)MemberwiseClone();
            copy.ItemStock = new Dictionary<string, int>(ItemStock, StringComparer.Ordinal);
            copy.ItemsUsed = new Dictionary<string, int>(ItemsUsed, StringComparer.Ordinal);
            copy.RaceUsed = new HashSet<int>(RaceUsed);
            copy.Buffs = Buffs.Select(buff => new ActiveBuff
            {
                PowerId = buff.PowerId, Name = buff.Name, Skill = buff.Skill, Bonus = buff.Bonus, Damage = buff.Damage,
                Actions = buff.Actions, TurnsLeft = buff.TurnsLeft, Fresh = buff.Fresh, Dice = buff.Dice, Element = buff.Element,
            }).ToList();
            copy.DamageFrom = new Dictionary<string, int>(DamageFrom, StringComparer.Ordinal);
            copy.PowerTotalUses = new Dictionary<string, int>(PowerTotalUses, StringComparer.Ordinal);
            copy.Statuses = Statuses.Select(effect => new StatusEffect { Id = effect.Id, Stacks = effect.Stacks, TurnsLeft = effect.TurnsLeft, SourceId = effect.SourceId }).ToList();
            copy.Stats = new FighterStats
            {
                Dealt = Stats.Dealt, Taken = Stats.Taken, Hits = Stats.Hits, Misses = Stats.Misses, Crits = Stats.Crits,
                Fumbles = Stats.Fumbles, Downs = Stats.Downs, Rescues = Stats.Rescues,
            };
            copy.PowerUses = new Dictionary<string, int>(PowerUses, StringComparer.Ordinal);
            copy.PowerCooldowns = new Dictionary<string, int>(PowerCooldowns, StringComparer.Ordinal);
            copy.Skills = new Dictionary<string, int>(Skills, StringComparer.Ordinal);
            copy.Immunities = new HashSet<string>(Immunities, StringComparer.Ordinal);
            copy.Powers = Powers.ToList();
            copy.WeaponStatusIds = WeaponStatusIds.ToList();
            copy.SummonAbilities = SummonAbilities.ToList();
            return copy;
        }
    }
}

public sealed record BossRequest(string Name, int Hp, int ReflexBonus, int ResistPhysical, int ResistMagic, int ResistPierce, string? TemplateId = null);

// O que aconteceu por último (para o site mostrar uma frase curta).
// Type: start, initiative, attack, hit, hitTimeout, miss, damage, passed, timeout,
// rescued, rescuedCritical, rescueFailed, rescueFumble, bleeding, died, mercy, revived, paused, resumed,
// magicHit, counter, counterDamage, counterTimeout, power (cura ou habilidade fora de ataque).
public sealed record CombatEvent(string Type, string? ActorId, string? TargetId, int? Value)
{
    public string? StatusId { get; init; }
    public bool Critical { get; init; }
    public string? AbilityName { get; init; }
    // O status escolhido não pegou (alvo imune).
    public bool Immune { get; init; }
    // Teste usado na defesa (null = Reflexos).
    public string? Skill { get; init; }
    // Vários status de uma vez (os que pegaram e os que o alvo é imune).
    public IReadOnlyList<string>? StatusIds { get; init; }
    public IReadOnlyList<string>? ImmuneIds { get; init; }
    // Área: quanto do dano o alvo levou (1, 0,5 ou 0,25).
    public double? Fraction { get; init; }
    // Ferimento grave (Livro do Jogador, seção 18): metade da vida num golpe, crítico que
    // derruba ou a vida em -10 ou menos. O mestre escolhe a sequela.
    public IReadOnlyList<string>? Wounds { get; init; }
    // Desfazer: o que foi desfeito.
    public CombatEvent? Undone { get; init; }
}

// Uma linha do registro do combate.
public sealed record LogEntry(int Round, CombatEvent Event);

public sealed record AreaTargetView(string Id, double? Fraction, int? Defense);

public sealed record FighterView(string Id, string? PlayerId, string Name, bool IsBoss, int? Initiative, int Hp, int HpMax,
    bool Down, bool Defeated, int Chances, bool LastChance, bool Dead, int? Dt, bool PotionUsed, int Reflex, int Medicine,
    IReadOnlyList<StatusView> Statuses, IReadOnlyDictionary<string, int> PowerUses, IReadOnlyDictionary<string, int> PowerCooldowns, BossView? Boss,
    string? TauntedById, int TauntTurns, SummonView? Summon, int Phase, string? Charging, bool IsNpc, string Category, IReadOnlyList<BuffView> Buffs,
    int ActionsLeft, int ActionsMax, bool MoveUsed, bool ReactionReady, Resistances? Resist, IReadOnlyList<int>? RaceUsed = null);

public sealed record SummonView(string? OwnerId, string Type, int? RoundsLeft, int Ea, int EaMax);

// Deadline: quando acaba o tempo do passo atual (ms desde 1970).
public sealed record CombatView(string Phase, bool Paused, int Round, string? CurrentId, string Step, string? TargetId, int AttackTotal,
    long Deadline, IReadOnlyList<FighterView> Fighters, CombatEvent? LastEvent, IReadOnlyList<StatusTick> Ticks, bool StatusApplied,
    string AttackType, bool Critical, IReadOnlyList<string> PendingStatusIds, string? AbilityName, string? AbilityNotation, string? CounterId, string? DefenseSkill,
    IReadOnlyList<AreaTargetView> AreaTargets, IReadOnlyList<string> ChosenTargets, IReadOnlyList<LogEntry> Log,
    IReadOnlyDictionary<string, string> Names, long AutoEndAt, int TurnSeconds, int DefenseSeconds, CombatEvent? UndoEvent, int UndoCount);
