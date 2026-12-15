using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.SignalR;

namespace RolagemRpg;

// Chefes completos e o combate automático.
// O chefe pronto (biblioteca do mestre) tem EA, ações por turno, uma arma principal (o
// ataque básico, com dano fixo), perícias com bônus e habilidades com máximo de usos.
// No modo automático o servidor joga por ele, respeitando a vez: escolhe um alvo de pé
// (aleatório ou evitando quem tem menos vida), não usa habilidade sem EA nem em recarga,
// não repete habilidade à toa e, se tirar 20 na defesa, contra-ataca com a arma.
// O mestre liga e desliga o automático e troca o jeito de escolher alvos a qualquer hora.
public sealed partial class TableHub
{
    private static readonly TimeSpan AutoDelay = TimeSpan.FromMilliseconds(1500);
    // Tempo para o alvo rolar a defesa (o mesmo de quem está na vez).
    private static readonly TimeSpan DefenseTime = TimeSpan.FromMinutes(1);
    private static readonly string[] TargetModes = { "random", "avoidWeak", "mostDamage" };
    private static readonly Regex DiceTerm = new(@"([+-]?)\s*(?:(\d*)d(\d+)|(\d+))", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    // Chance de o chefe usar uma habilidade de ataque em vez da arma (para não repetir sempre).
    private const int AbilityChancePercent = 35;

    // ---------- ataque, defesa e dano (jogadores e chefes) ----------

    // Quantos dados uma rolagem tem (ex.: "3d6+23+2d8+5" = 5).
    private static int DiceCount(string notation) =>
        DiceTerm.Matches(notation ?? string.Empty).Where(match => match.Groups[3].Success)
            .Sum(match => match.Groups[2].Length > 0 && int.TryParse(match.Groups[2].Value, out var count) ? count : 1);

    private static void StartAttack(RoomState room, CombatState combat, Fighter current, Fighter target, string type, List<string> statusIds,
        Power? power, bool weapon, int total, int? natural)
    {
        combat.AbilityName = null;
        combat.AbilityNotation = null;
        combat.DualDice = null;
        combat.FixedDamage = null;
        combat.PendingTauntTurns = 1;
        if (power is not null)
        {
            type = power.Kind;
            statusIds = power.StatusIds.ToList();
            var owner = current.MasterSide ? null : TryAccount(room, current);
            // Passiva "Marca"/"Golpe" da arma (das duas, no ataque duplo): role 1d20; com o valor
            // ou mais, o status entra junto.
            var dual = power.Id == DualId;
            if ((power.ItemId is not null || dual) && owner is not null
                && AccountStore.Instance.ReadActive(owner, sheet => (dual ? EquipRules.DualPair(sheet.Items) is var (main, off) ? new[] { main, off } : Array.Empty<InventoryItem>()
                    : sheet.Items.Where(item => item.Id == power.ItemId)).SelectMany(item => item.Traits).SelectMany(trait => trait.Fx).Where(fx => fx.T == "onhit").ToList()) is { } onHit)
            {
                foreach (var fx in onHit.Where(fx => !statusIds.Contains(fx.K) && Random.Shared.Next(1, 21) >= fx.V))
                {
                    statusIds.Add(fx.K);
                }
            }
            combat.PendingTauntTurns = power.TauntTurns;
            combat.AbilityName = power.Name;
            combat.AbilityNotation = power.Notation;
            if (dual)
            {
                combat.DualDice = DiceCount(power.Notation);
            }
            else if (power is { ItemId: null, Kind: "magic" } && owner is not null)
            {
                // Magia com foco empunhado: metade do bônus de raridade do foco.
                combat.AbilityNotation = AccountStore.Instance.ReadActive(owner, sheet => EquipRules.FocusNotation(power.Notation, sheet.Items)) ?? power.Notation;
            }
        }
        else if (weapon)
        {
            type = current.WeaponType;
            statusIds = current.WeaponStatusIds.ToList();
            combat.PendingTauntTurns = current.WeaponTauntTurns;
            combat.AbilityName = current.WeaponName.Length > 0 ? current.WeaponName : null;
            // Arma: rola o dado de dano dela (como as habilidades).
            combat.AbilityNotation = current.WeaponDice.Length > 0 ? current.WeaponDice : "0";
        }
        if (combat.AbilityNotation is { } rolled)
        {
            combat.AbilityNotation = WithImbue(current, rolled, power, weapon);
        }
        // Buff de perícia: entra no total do ataque.
        // Sem habilidade: a perícia sai do tipo (físico usa a melhor das duas Lutas de quem ataca).
        Func<string, int> test = TryAccount(room, current) is { } attackerAccount
            ? id => AccountStore.Instance.ReadActive(attackerAccount, sheet => sheet.SkillTest(id))
            : id => current.Skills.GetValueOrDefault(id);
        total += SkillBuff(current, power?.Skill ?? AbismoRules.AttackSkill(type, test))
            + AttackCondition(current, target);
        combat.TargetId = target.Id;
        combat.AttackType = type;
        combat.DefenseSkill = power?.DefenseSkill;
        combat.PendingStatusIds = statusIds;
        combat.Critical = natural == 20;
        combat.AttackTotal = total;
        combat.AutoNextUtc = DateTime.UtcNow + AutoDelay;
        // Alvo dormindo: acerto garantido (nem o 1 natural erra) e sem defesa.
        var sleeping = Asleep(target);
        // 1 natural no ataque sempre erra (espelho do 20, que sempre acerta).
        if (natural == 1 && !sleeping)
        {
            current.Stats.Misses++;
            combat.LastEvent = new CombatEvent("fumble", current.Id, target.Id, total) { AbilityName = combat.AbilityName };
            EndAction(combat, room);
            return;
        }
        if (type == "magic" || sleeping)
        {
            // Magia (ou alvo dormindo): o alvo não rola contra. Vai direto para o dano.
            current.Stats.Hits++;
            combat.LastEvent = new CombatEvent(sleeping ? "sleepHit" : "magicHit", current.Id, target.Id, total) { Critical = combat.Critical, AbilityName = combat.AbilityName };
            if (combat.FixedDamage is { } fixedDamage)
            {
                ApplyAttackDamage(room, combat, target, fixedDamage);
                return;
            }
            combat.Step = "damage";
            combat.StepEndsUtc = combat.TurnDeadline();
            return;
        }
        combat.Step = "reflex";
        combat.StepEndsUtc = combat.DefenseDeadline();
        combat.LastEvent = new CombatEvent("attack", current.Id, target.Id, total) { Critical = combat.Critical, AbilityName = combat.AbilityName };
    }

    // Ataque em área: sempre acerta (menos com 1 natural). O total vira a DT e cada alvo
    // rola a defesa: não passou = dano inteiro e status; passou = metade; 20 natural = 1/4.
    private static void StartAreaAttack(RoomState room, CombatState combat, Fighter current, List<Fighter> targets, Power power, int total, int? natural)
    {
        total += SkillBuff(current, power.Skill) + AttackCondition(current, null);
        combat.ResetAction();
        combat.AbilityName = power.Name;
        // Área: o imbuimento entra uma vez só (o dano é rolado uma vez para todos).
        var notation = power is { ItemId: null, Kind: "magic" } && !current.MasterSide && TryAccount(room, current) is { } caster
            ? AccountStore.Instance.ReadActive(caster, sheet => EquipRules.FocusNotation(power.Notation, sheet.Items)) ?? power.Notation
            : power.Notation;
        combat.AbilityNotation = WithImbue(current, notation, power, false);
        combat.AttackType = power.Kind;
        combat.DefenseSkill = power.DefenseSkill;
        combat.PendingStatusIds = power.StatusIds.ToList();
        combat.PendingTauntTurns = power.TauntTurns;
        combat.Critical = natural == 20;
        combat.AttackTotal = total;
        combat.AutoNextUtc = DateTime.UtcNow + AutoDelay;
        if (natural == 1)
        {
            current.Stats.Misses++;
            combat.LastEvent = new CombatEvent("fumble", current.Id, null, total) { AbilityName = power.Name };
            EndAction(combat, room);
            return;
        }
        current.Stats.Hits++;
        foreach (var target in targets)
        {
            // Quem dorme não se defende: leva o golpe inteiro.
            combat.AreaTargets.Add(new AreaTarget { Id = target.Id, Fraction = Asleep(target) ? 1 : null });
        }
        combat.Step = "areaDefense";
        combat.StepEndsUtc = combat.DefenseDeadline();
        combat.LastEvent = new CombatEvent("areaAttack", current.Id, null, total) { Critical = combat.Critical, AbilityName = power.Name, Skill = power.DefenseSkill };
        FinishAreaDefense(combat);
    }

    private static void ResolveAreaDefense(RoomState room, CombatState combat, Fighter defender, int total, int? natural)
    {
        total += SkillBuff(defender, combat.DefenseSkill ?? "reflexos") + DefenseCondition(defender);
        var entry = combat.AreaTargets.First(area => area.Id == defender.Id);
        entry.Defense = total;
        entry.Fraction = natural == 20 ? 0.25 : total >= combat.AttackTotal ? 0.5 : 1;
        combat.LastEvent = new CombatEvent("areaDefense", defender.Id, combat.Current?.Id, total) { Fraction = entry.Fraction, Skill = combat.DefenseSkill };
        FinishAreaDefense(combat);
    }

    // Todos rolaram: vai para o dano.
    private static void FinishAreaDefense(CombatState combat)
    {
        if (combat.AreaTargets.Any(area => area.Fraction is null))
        {
            return;
        }
        combat.Step = "damage";
        combat.StepEndsUtc = combat.TurnDeadline();
        combat.AutoNextUtc = DateTime.UtcNow + AutoDelay;
    }

    // Quem não rolou (tempo acabou ou o mestre passou) leva o dano inteiro.
    private static void ForfeitAreaDefense(RoomState room, CombatState combat, string eventType)
    {
        foreach (var area in combat.AreaTargets.Where(area => area.Fraction is null))
        {
            area.Fraction = 1;
            combat.LastEvent = new CombatEvent(eventType, combat.Current?.Id, area.Id, null);
        }
        FinishAreaDefense(combat);
    }

    // Reflexos do alvo: 20 natural = contra-ataque; 20 no ataque ou total maior = acerto
    // (empate é da defesa).
    private static void ResolveDefense(RoomState room, CombatState combat, Fighter target, int total, int? natural)
    {
        total += SkillBuff(target, combat.DefenseSkill ?? "reflexos") + DefenseCondition(target);
        var current = combat.Current!;
        combat.AutoNextUtc = DateTime.UtcNow + AutoDelay;
        if (natural == 20)
        {
            current.Stats.Misses++;
            combat.Critical = false;
            combat.PendingStatusIds = new List<string>();
            combat.FixedDamage = null;
            combat.Step = "counter";
            combat.CounterId = target.Id;
            combat.StepEndsUtc = combat.ReactionDeadline();
            combat.LastEvent = new CombatEvent("counter", target.Id, current.Id, total);
            return;
        }
        if (combat.Critical || combat.AttackTotal > total)
        {
            current.Stats.Hits++;
            combat.LastEvent = new CombatEvent("hit", current.Id, target.Id, total) { Skill = combat.DefenseSkill };
            if (combat.FixedDamage is { } fixedDamage)
            {
                ApplyAttackDamage(room, combat, target, fixedDamage);
                return;
            }
            combat.Step = "damage";
            combat.StepEndsUtc = combat.TurnDeadline();
            return;
        }
        current.Stats.Misses++;
        combat.LastEvent = new CombatEvent("miss", current.Id, target.Id, total) { Skill = combat.DefenseSkill };
        EndAction(combat, room);
    }

    // Dano do ataque: crítico (mágico ×1,3, físico e perfuração ×1,8) antes da
    // resistência do mesmo tipo; os status entram junto. Em área (target null), cada
    // alvo leva a parte dele.
    private static void ApplyAttackDamage(RoomState room, CombatState combat, Fighter? target, int raw)
    {
        var current = combat.Current!;
        var type = combat.AttackType;
        // Buff de dano de quem ataca.
        raw = WeakenDamage(current, Math.Max(0, raw + DamageBuff(current)));
        // Segunda fase do chefe: bônus de dano.
        if (current.Phase == 2 && current.Phase2 is { } phase)
        {
            raw = Math.Max(0, raw + phase.DamageBonus);
        }
        var dealt = combat.Critical ? (int)Math.Floor(raw * (type == "magic" ? 1.3 : 1.8)) : raw;
        if (target is null)
        {
            var sum = 0;
            var wounds = new List<string>();
            foreach (var area in combat.AreaTargets)
            {
                var victim = combat.Fighters.FirstOrDefault(fighter => fighter.Id == area.Id);
                if (victim is null)
                {
                    continue;
                }
                var fraction = area.Fraction ?? 1;
                area.Damage = Math.Max(0, (int)Math.Floor(SleepDamage(victim, dealt) * fraction) - ResistanceOf(room, victim, type));
                if (SevereWound(room, combat, victim, area.Damage))
                {
                    wounds.Add(victim.Id);
                }
                WakeUp(victim);
                sum += area.Damage;
                var hitEvent = new CombatEvent("areaHit", current.Id, victim.Id, area.Damage) { Fraction = fraction, AbilityName = combat.AbilityName };
                // Status só em quem levou o dano inteiro.
                combat.LastEvent = fraction >= 1 && !victim.Dead ? WithStatuses(room, combat, current, victim, hitEvent) : hitEvent;
            }
            combat.LastEvent = new CombatEvent("areaDamage", current.Id, null, sum) { Critical = combat.Critical, AbilityName = combat.AbilityName, Wounds = wounds.Count > 0 ? wounds : null };
            SummonsFollow(room, combat, current, null);
            EndAction(combat, room);
            return;
        }
        var damage = Math.Max(0, SleepDamage(target, dealt) - ResistanceOf(room, target, type));
        var wound = SevereWound(room, combat, target, damage);
        WakeUp(target);
        var damageEvent = new CombatEvent("damage", current.Id, target.Id, damage)
        {
            Critical = combat.Critical, AbilityName = combat.AbilityName, Wounds = wound ? new[] { target.Id } : null,
        };
        combat.LastEvent = target.Dead ? damageEvent : WithStatuses(room, combat, current, target, damageEvent);
        SummonsFollow(room, combat, current, target);
        EndAction(combat, room);
    }

    // Dá o dano e diz se foi ferimento grave: metade da vida máxima num golpe, crítico que
    // derruba ou a vida chegando a -10 ou menos (só quem estava de pé).
    private static bool SevereWound(RoomState room, CombatState combat, Fighter victim, int damage)
    {
        var before = HpOf(room, victim);
        var max = Math.Max(1, MaxHpOf(room, victim));
        DamageFighter(room, combat, victim, damage, combat.Current);
        var after = HpOf(room, victim);
        return before > 0 && damage > 0 && (damage * 2 >= max || (combat.Critical && after <= 0) || after <= -10);
    }

    // Aplica os status pendentes do ataque e anota no evento quais pegaram.
    private static CombatEvent WithStatuses(RoomState room, CombatState combat, Fighter source, Fighter target, CombatEvent baseEvent)
    {
        if (combat.PendingStatusIds.Count == 0)
        {
            return baseEvent;
        }
        var applied = new List<string>();
        var immune = new List<string>();
        foreach (var statusId in combat.PendingStatusIds)
        {
            var ok = statusId == Power.Taunt ? ApplyTaunt(target, source, combat.PendingTauntTurns) : AddStatusStack(room, combat, target, statusId, source.Id);
            (ok ? applied : immune).Add(statusId);
        }
        return baseEvent with { StatusIds = applied, ImmuneIds = immune, StatusId = applied.FirstOrDefault(), Immune = applied.Count == 0 };
    }

    // Provocar: o alvo precisa atacar quem provocou, por alguns turnos dele.
    private static bool ApplyTaunt(Fighter target, Fighter source, int turns)
    {
        if (target.Immunities.Contains(Power.Taunt) || target.IsBoss == source.IsBoss)
        {
            return false;
        }
        target.TauntedById = source.Id;
        target.TauntTurnsLeft = Math.Max(1, turns);
        return true;
    }

    // Contra-ataque garantido (crítico na defesa): sem defesa do atacante.
    private static void ApplyCounter(RoomState room, CombatState combat, Fighter counter, string type, int raw)
    {
        var current = combat.Current!;
        var damage = Math.Max(0, raw - ResistanceOf(room, current, type));
        DamageFighter(room, combat, current, damage, counter);
        combat.LastEvent = new CombatEvent("counterDamage", counter.Id, current.Id, damage);
        EndAction(combat, room);
    }

    // Fim de uma ação: se quem está na vez ainda tem ações (chefes com mais de uma),
    // continua com ele; senão passa a vez.
    private static void EndAction(CombatState combat, RoomState room)
    {
        var current = combat.Current;
        if (combat.Phase == "turns" && current is not null && current.ActionsLeft > 1 && !current.Dead && HpOf(room, current) > 0)
        {
            current.ActionsLeft--;
            combat.ResetAction();
            combat.StepEndsUtc = combat.TurnDeadline();
            combat.AutoNextUtc = DateTime.UtcNow + AutoDelay;
            return;
        }
        Advance(combat, room);
    }

    // O alvo não defendeu (tempo acabou ou o mestre passou a vez dele): o ataque entra.
    private static void ForfeitDefense(RoomState room, CombatState combat, string eventType)
    {
        var current = combat.Current!;
        current.Stats.Hits++;
        combat.LastEvent = new CombatEvent(eventType, current.Id, combat.TargetId, null);
        if (combat.FixedDamage is { } fixedDamage)
        {
            ApplyAttackDamage(room, combat, FindFighter(combat, combat.TargetId), fixedDamage);
            return;
        }
        combat.Step = "damage";
        combat.StepEndsUtc = combat.TurnDeadline();
        combat.AutoNextUtc = DateTime.UtcNow + AutoDelay;
    }

    // O mestre passa a vez de quem devia defender: o dano entra garantido.
    public Task SkipDefense() => MasterCombat((room, combat) =>
    {
        if (combat is { Phase: "turns", Step: "areaDefense" } && combat.Current is not null)
        {
            ForfeitAreaDefense(room, combat, "areaSkipped");
            return;
        }
        if (combat is not { Phase: "turns", Step: "reflex" } || combat.TargetId is null || combat.Current is null)
        {
            throw new HubException("WRONG_STEP");
        }
        ForfeitDefense(room, combat, "hitSkipped");
    });

    // ---------- chefe a partir do modelo ----------

    private static Fighter FighterFromTemplate(BossTemplate template, string nameSuffix = "")
    {
        var fighter = new Fighter
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            NameSuffix = nameSuffix,
            Category = template.Category,
            IsBoss = template.Category != "npc",
            IsNpc = template.Category == "npc",
            TemplateId = template.Id,
            Hp = template.Hp,
            Ea = template.Ea,
        };
        ApplyTemplate(fighter, template);
        fighter.ActionsLeft = fighter.Actions;
        return fighter;
    }

    // Edição ao vivo: troca tudo menos a vida e a EA atuais (e o que já foi usado).
    private static void ApplyTemplate(Fighter fighter, BossTemplate template)
    {
        fighter.Name = template.Name + fighter.NameSuffix;
        fighter.HpMax = template.Hp;
        fighter.EaMax = template.Ea;
        fighter.ReflexBonus = template.ReflexBonus;
        fighter.Resist = new Resistances { Physical = template.ResistPhysical, Magic = template.ResistMagic, Pierce = template.ResistPierce };
        fighter.Actions = Math.Max(1, template.Actions);
        fighter.ActionsLeft = Math.Min(fighter.ActionsLeft, fighter.Actions);
        fighter.WeaponName = template.WeaponName;
        fighter.WeaponDice = template.WeaponDice;
        fighter.Immunities = new HashSet<string>(template.Immunities, StringComparer.Ordinal);
        fighter.WeaponStatusIds = template.WeaponStatusIds.ToList();
        fighter.WeaponTauntTurns = template.WeaponTauntTurns;
        fighter.Phase2 = template.Phase2;
        fighter.WeaponType = template.WeaponType;
        fighter.Skills = new Dictionary<string, int>(template.Skills, StringComparer.Ordinal);
        fighter.Powers = template.Powers.Select(power => power.Normalized()).Concat(ItemPowers(template.Inventory, skill => template.Skills.GetValueOrDefault(skill))).ToList();
        fighter.ItemStock = template.Inventory.ToDictionary(item => item.Id, item => item.Quantity, StringComparer.Ordinal);
        fighter.Inventory = template.Inventory.ToList();
        fighter.Drops = template.Drops.ToList();
        fighter.Fragments = template.Fragments;
        fighter.DragonFragments = template.DragonFragments;
    }

    private static BossTemplate? MasterTemplate(RoomState room, string templateId) =>
        room.Players.Values.FirstOrDefault(player => player.IsMaster)?.AccountId is { } accountId
            ? AccountStore.Instance.Bosses(accountId).FirstOrDefault(boss => boss.Id == templateId)
            : null;

    // ---------- comandos do mestre ----------

    // O mestre salvou o chefe no Escudo: os chefes desse modelo na mesa mudam na hora.
    public Task RefreshBoss(string templateId) => MasterCombat((room, combat) =>
    {
        if (combat is null || string.IsNullOrEmpty(templateId))
        {
            return;
        }
        var template = MasterTemplate(room, templateId) ?? throw new HubException("INVALID_REQUEST");
        foreach (var fighter in combat.Fighters.Where(fighter => fighter.TemplateId == templateId))
        {
            ApplyTemplate(fighter, template);
        }
    });

    public Task SetBossAuto(string fighterId, bool auto) => MasterCombat((_, combat) =>
    {
        var fighter = FindFighter(combat, fighterId);
        if (!fighter.MasterSide)
        {
            throw new HubException("INVALID_REQUEST");
        }
        fighter.Auto = auto;
        combat!.AutoNextUtc = DateTime.UtcNow + AutoDelay;
    });

    public Task SetBossTargeting(string fighterId, string mode) => MasterCombat((_, combat) =>
    {
        var fighter = FindFighter(combat, fighterId);
        if (!fighter.MasterSide || !TargetModes.Contains(mode))
        {
            throw new HubException("INVALID_REQUEST");
        }
        fighter.Targeting = mode;
    });

    // Cura (habilidade ou poção do inventário) do chefe ou NPC controlado pelo mestre: o
    // servidor rola. Sem alvo, cura quem usa; o NPC pode curar um jogador ou outro aliado.
    public Task BossRecover(string powerId, string? targetId) => TurnAction((room, combat, current, actor) =>
    {
        if (!current.MasterSide || combat.Step != "act")
        {
            throw new HubException("WRONG_STEP");
        }
        var power = current.Powers.FirstOrDefault(candidate => candidate.Id == powerId) ?? throw new HubException("NO_ABILITY");
        if (power.Kind != "recovery")
        {
            throw new HubException("INVALID_REQUEST");
        }
        var target = string.IsNullOrEmpty(targetId) ? current : FindFighter(combat, targetId);
        if (target.IsBoss != current.IsBoss || target.Dead || (target.LocalHp && target.Hp <= 0))
        {
            throw new HubException("TARGET_UNAVAILABLE");
        }
        BossHeal(room, combat, current, power, target);
    });

    private static void BossHeal(RoomState room, CombatState combat, Fighter boss, Power power, Fighter? target = null)
    {
        target ??= boss;
        var potion = power.ItemId is not null;
        if (potion && boss.PotionUsed)
        {
            throw new HubException("POTION_USED");
        }
        UsePower(room, combat, boss, null, power.Id, new List<string>());
        var amount = BossRoll(room, boss, power.Notation, "ability", label: power.Name, recoverStat: power.RecoverStat).Total;
        if (target.LocalHp)
        {
            if (power.RecoverStat == "ea")
            {
                var before = target.Ea;
                target.Ea = Math.Min(target.EaMax, target.Ea + amount);
                amount = target.Ea - before;
            }
            else
            {
                var before = target.Hp;
                target.Hp = Math.Min(target.HpMax, target.Hp + amount);
                amount = target.Hp - before;
            }
        }
        else if (TryAccount(room, target) is { } accountId)
        {
            int before = 0, after = 0;
            AccountStore.Instance.ChangeStatus(accountId, null, power.RecoverStat, (current, max) =>
            {
                before = current;
                // Caído: a cura sobe a vida só até 0 (diminui a DT, mas não levanta).
                var ceiling = power.RecoverStat == "hp" && current <= 0 ? 0 : max;
                after = Math.Max(current, Math.Min(ceiling, current + amount));
                return after;
            });
            amount = after - before;
            combat.ChangedAccounts.Add(accountId);
        }
        combat.LastEvent = new CombatEvent("power", boss.Id, target == boss ? null : target.Id, amount) { AbilityName = power.Name };
        if (potion)
        {
            // Poção: uma por turno, sem gastar a vez.
            boss.PotionUsed = true;
            combat.StepEndsUtc = combat.TurnDeadline();
            combat.AutoNextUtc = DateTime.UtcNow + AutoDelay;
            return;
        }
        EndAction(combat, room);
    }

    // ---------- combate automático ----------

    private static bool CanUse(Fighter boss, Power power) =>
        !SilencedBlocks(boss, power.Kind) &&
        (!power.Phase2Only || boss.Phase == 2)
        && power.EaCost <= boss.Ea
        && !(power.ItemId is { } itemId && (boss.ItemsLeft(itemId) <= 0 || (power.Kind == "recovery" && boss.PotionUsed)))
        && !(boss.PowerCooldowns.TryGetValue(power.Id, out var left) && left > 0)
        && !(power.UsesPerTurn > 0 && boss.PowerUses.GetValueOrDefault(power.Id) >= power.UsesPerTurn)
        && !(power.MaxUses > 0 && boss.PowerTotalUses.GetValueOrDefault(power.Id) >= power.MaxUses);

    // Um passo do automático (chamado pelo relógio do combate). true = algo mudou.
    private static bool AutoStep(RoomState room, CombatState combat, DateTime now)
    {
        if (combat.Paused)
        {
            return false;
        }
        if (combat.Phase == "initiative")
        {
            var rolled = false;
            foreach (var boss in combat.Fighters.Where(fighter => fighter.MasterSide && fighter.Auto && fighter.Initiative is null))
            {
                var (initiative, initiativeNatural) = BossRoll(room, boss, "1d20", "initiative");
                boss.Initiative = initiative;
                boss.InitiativeNatural = initiativeNatural;
                combat.LastEvent = new CombatEvent("initiative", boss.Id, null, boss.Initiative);
                rolled = true;
            }
            return rolled;
        }
        if (combat.Phase != "turns" || now < combat.AutoNextUtc || combat.Current is not { } current)
        {
            return false;
        }
        // Defesa de um chefe automático.
        if (combat.Step == "reflex" && combat.TargetId is not null && FindFighter(combat, combat.TargetId) is { } defender && AutoDefender(defender))
        {
            // Teste da habilidade (se o chefe não tiver a perícia, d20 sem bônus) ou Reflexos.
            var bonus = combat.DefenseSkill is { } defenseSkill ? defender.Skills.GetValueOrDefault(defenseSkill) : defender.ReflexBonus;
            var (defense, natural) = BossRoll(room, defender, WithBonus(bonus), "reflex");
            CountBossNatural(defender, natural ?? 0);
            ResolveDefense(room, combat, defender, defense, natural);
            return true;
        }
        // Área: os chefes automáticos atingidos rolam a defesa deles.
        if (combat.Step == "areaDefense")
        {
            var rolled = false;
            foreach (var area in combat.AreaTargets.Where(area => area.Fraction is null).ToList())
            {
                if (FindFighter(combat, area.Id) is { } boss && AutoDefender(boss))
                {
                    var bonus = combat.DefenseSkill is { } skill ? boss.Skills.GetValueOrDefault(skill) : boss.ReflexBonus;
                    var (defense, natural) = BossRoll(room, boss, WithBonus(bonus), "reflex");
                    CountBossNatural(boss, natural ?? 0);
                    ResolveAreaDefense(room, combat, boss, defense, natural);
                    rolled = true;
                }
            }
            if (rolled)
            {
                return true;
            }
        }
        // 20 na defesa do chefe automático: contra-ataca quem atacou, com a arma.
        if (combat.Step == "counter" && combat.CounterId is not null && FindFighter(combat, combat.CounterId) is { } counter && AutoDefender(counter))
        {
            ApplyCounter(room, combat, counter, counter.WeaponType,
                BossRoll(room, counter, counter.WeaponDice.Length > 0 ? counter.WeaponDice : "0", "damage", counter.WeaponType).Total);
            return true;
        }
        if (!current.MasterSide || !current.Auto)
        {
            return false;
        }
        if (combat.Step == "act")
        {
            if (current.IsSummon)
            {
                SummonAct(room, combat, current);
            }
            else
            {
                BossAct(room, combat, current);
            }
            return true;
        }
        if (combat.Step == "damage" && (combat.TargetId is not null || combat.IsArea))
        {
            ApplyAttackDamage(room, combat, combat.IsArea ? null : FindFighter(combat, combat.TargetId), combat.FixedDamage
                ?? BossRoll(room, current, combat.AbilityNotation ?? "0", "damage", combat.AttackType).Total);
            return true;
        }
        return false;
    }

    private static void BossAct(RoomState room, CombatState combat, Fighter boss)
    {
        // Jogadores (e summons deles) de pé: nunca ataca quem está caído ou morto.
        var targets = Enemies(room, combat, boss);
        if (targets.Count == 0)
        {
            combat.LastEvent = new CombatEvent("passed", boss.Id, null, null);
            Advance(combat, room);
            return;
        }
        // Carregou na vez anterior: solta agora.
        if (boss.ChargingPowerId is { } chargingId && boss.Powers.FirstOrDefault(candidate => candidate.Id == chargingId) is { } charged)
        {
            BossStrike(room, combat, boss, charged, targets, release: true);
            return;
        }
        var usable = boss.Powers.Where(power => CanUse(boss, power)).ToList();
        // NPC: se tem cura de vida, sempre cura quem está com a vida muito baixa.
        if (boss.IsNpc && usable.FirstOrDefault(power => power.Kind == "recovery" && power.RecoverStat == "hp") is { } allyHeal
            && WeakestAlly(room, combat, boss) is { } ally)
        {
            BossHeal(room, combat, boss, allyHeal, ally);
            return;
        }
        // Machucado: se tem cura disponível, se cura antes de atacar.
        var heal = usable.FirstOrDefault(power => power.Kind == "recovery"
            && (power.RecoverStat == "ea" ? boss.Ea * 2 < boss.EaMax : boss.Hp * 2 < boss.HpMax));
        if (heal is not null)
        {
            BossHeal(room, combat, boss, heal);
            return;
        }
        // Buff que ainda não está ativo: às vezes usa antes de atacar.
        if (AutoBuff(room, combat, boss, usable))
        {
            return;
        }
        // Invocação: sem summons vivos, invoca; com alguns, de vez em quando.
        var summon = usable.FirstOrDefault(power => power.IsSummon);
        var alive = combat.Fighters.Count(fighter => fighter.IsSummon && fighter.OwnerId == boss.Id && !fighter.Dead);
        if (summon is not null && alive < MaxSummonsPerOwner && (alive == 0 || RandomNumberGenerator.GetInt32(100) < 25))
        {
            UsePower(room, combat, boss, null, summon.Id, new List<string>());
            SpawnSummons(room, combat, boss, summon);
            EndAction(combat, room);
            return;
        }
        var attacks = usable.Where(power => power.IsAttack).ToList();
        var useAbility = attacks.Count > 0 && (boss.WeaponDice.Length == 0 || RandomNumberGenerator.GetInt32(100) < AbilityChancePercent);
        var chosen = useAbility ? attacks[RandomNumberGenerator.GetInt32(attacks.Count)] : null;
        // Provocado: ataca quem provocou (com ataque de um alvo só).
        if (TauntLock(room, combat, boss) is not null && chosen is { IsArea: true })
        {
            chosen = boss.WeaponDice.Length > 0 ? null : attacks.FirstOrDefault(candidate => !candidate.IsArea);
        }
        BossStrike(room, combat, boss, chosen, targets, release: false);
    }

    // Ataque do chefe automático com a arma (power null) ou uma habilidade. Habilidade
    // com carga: na primeira vez só anuncia; na vez seguinte (release) ataca.
    private static void BossStrike(RoomState room, CombatState combat, Fighter boss, Power? power, List<Fighter> targets, bool release)
    {
        if (power is not null && !release)
        {
            UsePower(room, combat, boss, null, power.Id, new List<string>());
            if (power.Charge)
            {
                boss.ChargingPowerId = power.Id;
                combat.LastEvent = new CombatEvent("charging", boss.Id, null, null) { AbilityName = power.Name };
                EndAction(combat, room);
                return;
            }
        }
        if (release)
        {
            boss.ChargingPowerId = null;
        }
        var taunter = TauntLock(room, combat, boss);
        var target = taunter is not null && targets.Contains(taunter) ? taunter : PickTarget(room, boss, targets);
        combat.TargetId = target.Id;
        var type = power?.Kind ?? boss.WeaponType;
        var skill = power?.Skill ?? AbismoRules.AttackSkill(type, id => boss.Skills.GetValueOrDefault(id));
        var bonus = boss.Skills.GetValueOrDefault(skill) + (boss.Phase == 2 ? boss.Phase2?.AttackBonus ?? 0 : 0);
        var (attack, natural) = BossRoll(room, boss, WithBonus(bonus), "attack", label: power?.Name);
        CountBossNatural(boss, natural ?? 0);
        if (power is { IsArea: true })
        {
            // Área: todos os inimigos de pé ("todos") ou um sorteio de vários.
            var hit = power.Area == "area" || targets.Count <= 2 ? targets
                : targets.OrderBy(_ => RandomNumberGenerator.GetInt32(1000)).Take(RandomNumberGenerator.GetInt32(2, targets.Count + 1)).ToList();
            StartAreaAttack(room, combat, boss, hit, power, attack, natural);
            return;
        }
        StartAttack(room, combat, boss, target, type, new List<string>(), power, power is null, attack, natural);
    }

    // Defesas que o servidor rola sozinho: chefe no automático e qualquer summon.
    private static bool AutoDefender(Fighter fighter) => fighter.IsSummon || (fighter.MasterSide && fighter.Auto);

    // Chefe entrou na segunda fase (vida na porcentagem do modelo ou menos).
    private static void CheckPhase(CombatState combat, Fighter boss)
    {
        if (boss is not { MasterSide: true, IsSummon: false, Phase: 1, Phase2: { } phase } || boss.HpMax <= 0 || boss.Hp <= 0)
        {
            return;
        }
        if (boss.Hp * 100 <= boss.HpMax * phase.HpPercent)
        {
            boss.Phase = 2;
            if (phase.Targeting.Length > 0)
            {
                boss.Targeting = phase.Targeting;
            }
            combat.LastEvent = new CombatEvent("phaseTwo", boss.Id, null, phase.HpPercent);
        }
    }

    // Aleatório; "evitar quem tem menos vida": sorteio com peso pela vida atual;
    // "focar quem causou mais dano": quem mais feriu o chefe (empate, sorteio).
    private static Fighter PickTarget(RoomState room, Fighter boss, List<Fighter> targets)
    {
        if (boss.Targeting == "mostDamage" && targets.Count > 1)
        {
            var most = targets.Max(target => boss.DamageFrom.GetValueOrDefault(target.Id));
            if (most > 0)
            {
                var top = targets.Where(target => boss.DamageFrom.GetValueOrDefault(target.Id) == most).ToList();
                return top[RandomNumberGenerator.GetInt32(top.Count)];
            }
        }
        if (boss.Targeting != "avoidWeak" || targets.Count == 1)
        {
            return targets[RandomNumberGenerator.GetInt32(targets.Count)];
        }
        var weights = targets.Select(target => Math.Max(1, HpOf(room, target))).ToArray();
        var pick = RandomNumberGenerator.GetInt32(weights.Sum());
        for (var index = 0; index < targets.Count; index++)
        {
            pick -= weights[index];
            if (pick < 0)
            {
                return targets[index];
            }
        }
        return targets[^1];
    }

    private static void CountBossNatural(Fighter fighter, int natural)
    {
        if (natural == 20)
        {
            fighter.Stats.Crits++;
        }
        else if (natural == 1)
        {
            fighter.Stats.Fumbles++;
        }
    }

    private static BossView BossDetails(Fighter boss) => new(
        boss.Ea, boss.EaMax, boss.Actions, boss.ActionsLeft, boss.WeaponName, boss.WeaponDice, boss.WeaponType,
        new Dictionary<string, int>(boss.Skills),
        boss.Powers.Select(power => new BossPowerView(power.Id, power.Name, power.Kind, power.Notation, power.Skill, power.EaCost, power.UsesPerTurn,
            power.Cooldown, power.MaxUses, power.StatusIds.ToArray(), power.RecoverStat, boss.PowerTotalUses.GetValueOrDefault(power.Id),
            boss.PowerUses.GetValueOrDefault(power.Id), boss.PowerCooldowns.GetValueOrDefault(power.Id), power.DefenseSkill, power.Description,
            power.Area, power.TauntTurns, power.ItemId is null ? null : power.ItemConsumes ? (power.Kind == "recovery" ? "potion" : "consumable") : "weapon",
            power.ItemId is { } itemId ? boss.ItemsLeft(itemId) : null)).ToArray(),
        boss.Auto, boss.Targeting, boss.TemplateId, boss.Immunities.ToArray(), boss.WeaponStatusIds.ToArray(), boss.WeaponTauntTurns,
        boss.Fragments, boss.Drops.Select(item => item.Name).ToArray());

    // Mestre: quantos Fragmentos Abissais o inimigo deixa ao cair (0 a 9; cada jogador recebe).
    public Task SetFighterFragments(string fighterId, int fragments) => MasterCombat((_, combat) =>
    {
        var fighter = FindFighter(combat, fighterId);
        if (!fighter.IsBoss || fighter.IsSummon)
        {
            throw new HubException("INVALID_REQUEST");
        }
        fighter.Fragments = Math.Clamp(fragments, 0, 9);
    });

    // Rolagem simples do lado do servidor (ex.: "2d6+3", "1d8-1+2"). Inválida = 0.
    public static int RollNotation(string? notation) => RollDetailed(notation).Total;

    // Mesma rolagem, guardando cada dado (para mostrar a rolagem do chefe na mesa dele).
    public static (int Total, List<RollDie> Dice, string Output) RollDetailed(string? notation)
    {
        var text = (notation ?? string.Empty).Replace(" ", string.Empty);
        var dice = new List<RollDie>();
        if (text.Length == 0 || text.Length > 60)
        {
            return (0, dice, "0");
        }
        var total = 0;
        var position = 0;
        var parts = new List<string>();
        foreach (Match match in DiceTerm.Matches(text))
        {
            if (match.Index != position)
            {
                return (0, new List<RollDie>(), "0");
            }
            position = match.Index + match.Length;
            var sign = match.Groups[1].Value == "-" ? -1 : 1;
            var signText = parts.Count == 0 ? (sign < 0 ? "-" : string.Empty) : (sign < 0 ? "-" : "+");
            if (match.Groups[3].Success)
            {
                var count = match.Groups[2].Value.Length == 0 ? 1 : int.Parse(match.Groups[2].Value);
                var sides = int.Parse(match.Groups[3].Value);
                if (count is < 1 or > 100 || sides is < 1 or > 1000)
                {
                    return (0, new List<RollDie>(), "0");
                }
                var values = new List<int>();
                for (var index = 0; index < count; index++)
                {
                    var value = RandomNumberGenerator.GetInt32(1, sides + 1);
                    values.Add(value);
                    dice.Add(new RollDie(sides, value, value, true));
                }
                total += sign * values.Sum();
                parts.Add($"{signText}[{string.Join(", ", values)}]");
            }
            else if (int.TryParse(match.Groups[4].Value, out var constant) && constant <= 10000)
            {
                total += sign * constant;
                parts.Add($"{signText}{constant}");
            }
        }
        if (position != text.Length)
        {
            return (0, new List<RollDie>(), "0");
        }
        total = Math.Max(0, total);
        return (total, dice, $"{text}: {string.Concat(parts)} = {total}");
    }

    // Rola pelo chefe e deixa a rolagem na fila para aparecer na mesa dele (para todos).
    private static (int Total, int? Natural) BossRoll(RoomState room, Fighter boss, string notation, string kind,
        string? damageType = null, string? label = null, int? applied = null, string? recoverStat = null)
    {
        var (total, dice, output) = RollDetailed(notation);
        // Summon de jogador: rola na mesa do dono, com os dados dele. Chefe e summons do
        // chefe: na mesa do chefe, com os dados do mestre.
        var owner = boss is { IsSummon: true, IsBoss: false } && boss.OwnerPlayerId is { } ownerId && room.Players.TryGetValue(ownerId, out var found) ? found : null;
        var master = owner ?? room.Players.Values.FirstOrDefault(player => player.IsMaster);
        if (master is not null)
        {
            var roll = new SharedRoll(Guid.NewGuid().ToString(), master.Id, boss.Name, boss.Name, master.Id, notation, total, output,
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), false, dice.Take(MaxRollDice).ToArray(), Math.Max(0, dice.Count - MaxRollDice),
                owner?.LastDiceColor ?? "crimson", owner?.LastDiceStyle ?? "dragon", kind, null, recoverStat, damageType, 0, applied, label, false, false, boss.Id,
                SummonSeat: boss.IsSummon);
            room.PendingRolls.Add(roll);
            room.Rolls.Add(roll);
            if (room.Rolls.Count > MaxRollHistory)
            {
                room.Rolls.RemoveAt(0);
            }
        }
        var natural = dice.FirstOrDefault(die => die.Sides == 20);
        return (total, natural is null ? null : (int)natural.Natural);
    }

    private static string WithBonus(int bonus) => bonus == 0 ? "1d20" : bonus > 0 ? $"1d20+{bonus}" : $"1d20{bonus}";
}

public sealed record BossPowerView(string Id, string Name, string Kind, string Notation, string Skill, int EaCost, int UsesPerTurn,
    int Cooldown, int MaxUses, IReadOnlyList<string> StatusIds, string RecoverStat, int UsedTotal, int UsedThisTurn, int CooldownLeft,
    string? DefenseSkill, string Description, string Area, int TauntTurns, string? ItemCategory, int? ItemsLeft);

// Só o mestre recebe: detalhes do chefe (arma, perícias, habilidades, EA, automático).
public sealed record BossView(int Ea, int EaMax, int Actions, int ActionsLeft, string WeaponName, string WeaponDice, string WeaponType,
    IReadOnlyDictionary<string, int> Skills, IReadOnlyList<BossPowerView> Powers, bool Auto, string Targeting, string? TemplateId,
    IReadOnlyList<string> Immunities, IReadOnlyList<string> WeaponStatusIds, int WeaponTauntTurns, int Fragments, IReadOnlyList<string> Drops);
