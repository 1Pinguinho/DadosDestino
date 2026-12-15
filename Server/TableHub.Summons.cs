using System.Security.Cryptography;
using Microsoft.AspNetCore.SignalR;

namespace RolagemRpg;

// Summons (habilidade de invocação), de jogadores e de chefes.
// - Summon de jogador: não tem vez. Quando o dono acerta um ataque, ele bate junto no
//   mesmo alvo (em área, num inimigo sorteado). A defesa dele rola sozinha.
// - Summon de chefe: tem vez própria (rola iniciativa ao nascer, com metade da iniciativa
//   do chefe como bônus) e só ataca a partir da rodada seguinte. Escolhe o alvo ao acaso,
//   com chance um pouco menor em quem tem menos vida.
// - Reflexos = metade do dono. Com habilidades que gastam EA, a EA máxima é metade da do
//   dono; sem EA, ele usa o ataque básico.
// - Companheiro fica até morrer; Invocação some depois das rodadas. No máximo 6 por dono.
public sealed partial class TableHub
{
    private const int MaxSummonsPerOwner = SummonDef.MaxCount;
    // Chance de o summon usar uma habilidade (com EA) em vez do ataque básico.
    private const int SummonAbilityChancePercent = 60;

    // Tira lutadores da ordem sem perder de quem é a vez.
    private static void RemoveFighters(CombatState combat, Func<Fighter, bool> remove)
    {
        var current = combat.Current;
        for (var index = combat.Fighters.Count - 1; index >= 0; index--)
        {
            if (remove(combat.Fighters[index]))
            {
                combat.Fighters.RemoveAt(index);
                if (index < combat.TurnIndex)
                {
                    combat.TurnIndex--;
                }
            }
        }
        if (current is not null && combat.Fighters.Contains(current))
        {
            combat.TurnIndex = combat.Fighters.IndexOf(current);
        }
        combat.TurnIndex = Math.Clamp(combat.TurnIndex, -1, Math.Max(0, combat.Fighters.Count - 1));
    }

    // Começo de uma rodada: as Invocações contam uma rodada a menos (e somem no fim).
    private static void NewRound(RoomState room, CombatState combat)
    {
        foreach (var summon in combat.Fighters.Where(fighter => fighter.IsSummon && fighter.RoundsLeft is not null && !fighter.Dead).ToList())
        {
            summon.RoundsLeft--;
            if (summon.RoundsLeft <= 0)
            {
                summon.Dead = true;
                combat.LastEvent = new CombatEvent("summonGone", summon.OwnerId, summon.Id, null);
            }
        }
        RemoveFighters(combat, fighter => fighter.IsSummon && fighter.Dead);
    }

    // Cria os summons da habilidade. Gasta a ação de quem invocou.
    private static void SpawnSummons(RoomState room, CombatState combat, Fighter owner, Power power)
    {
        var def = power.Summon ?? new SummonDef();
        var baseName = def.Name.Length > 0 ? def.Name : power.Name;
        var reflex = owner.LocalHp ? owner.ReflexBonus
            : TryAccount(room, owner) is { } reflexAccount ? AccountStore.Instance.ReadActive(reflexAccount, sheet => sheet.ReflexTest()) : 0;
        var eaMax = owner.LocalHp ? owner.EaMax
            : TryAccount(room, owner) is { } eaAccount ? AccountStore.Instance.Status(eaAccount)?.EaMax ?? 0 : 0;
        var attack = owner.LocalHp ? owner.Skills.GetValueOrDefault("luta") + owner.AttackBonus
            : TryAccount(room, owner) is { } attackAccount ? AccountStore.Instance.ReadActive(attackAccount, sheet => sheet.SkillTest("luta")) : 0;
        var usesEa = def.Abilities.Any(ability => ability.EaCost > 0);
        var ownerInitiative = owner.Initiative ?? 0;
        var created = new List<Fighter>();
        for (var index = 0; index < def.Count; index++)
        {
            var summon = new Fighter
            {
                Id = Guid.NewGuid().ToString("N")[..12],
                IsBoss = owner.IsBoss,
                IsSummon = true,
                OwnerId = owner.Id,
                OwnerPlayerId = owner.IsBoss ? null : owner.PlayerId,
                SummonType = def.Type,
                RoundsLeft = def.Type == "invocation" ? def.Rounds : null,
                SummonedRound = combat.Round,
                Name = def.Count > 1 ? $"{baseName} {index + 1}" : baseName,
                Hp = def.Hp,
                HpMax = def.Hp,
                ReflexBonus = (int)Math.Floor(reflex / 2.0),
                AttackBonus = (int)Math.Floor(attack / 2.0),
                EaMax = usesEa ? eaMax / 2 : 0,
                Ea = usesEa ? eaMax / 2 : 0,
                WeaponName = baseName,
                WeaponDice = power.Notation,
                WeaponType = def.DamageType,
                WeaponStatusIds = def.StatusIds.ToList(),
                WeaponTauntTurns = def.TauntTurns,
                SummonAbilities = def.Abilities.ToList(),
                Auto = true,
                Targeting = "summon",
            };
            if (owner.IsBoss)
            {
                // Iniciativa: 1d20 + metade da iniciativa do chefe; a ordem já se ajusta.
                var (initiative, natural) = BossRoll(room, summon, WithBonus(ownerInitiative / 2), "initiative");
                summon.Initiative = initiative;
                summon.InitiativeNatural = natural;
                InsertByInitiative(combat, summon);
            }
            else
            {
                // Summon de jogador fica logo depois do dono (não tem vez própria).
                var at = combat.Fighters.IndexOf(owner) + 1 + combat.Fighters.Count(fighter => fighter.IsSummon && fighter.OwnerId == owner.Id);
                at = Math.Clamp(at, 0, combat.Fighters.Count);
                combat.Fighters.Insert(at, summon);
                if (at <= combat.TurnIndex)
                {
                    combat.TurnIndex++;
                }
            }
            combat.Names[summon.Id] = summon.Name;
            created.Add(summon);
        }
        // Mais de 6 do mesmo dono: os mais antigos vão embora.
        var mine = combat.Fighters.Where(fighter => fighter.IsSummon && fighter.OwnerId == owner.Id).ToList();
        var extra = mine.Take(Math.Max(0, mine.Count - MaxSummonsPerOwner)).ToHashSet();
        RemoveFighters(combat, fighter => extra.Contains(fighter));
        combat.LastEvent = new CombatEvent("summoned", owner.Id, null, created.Count) { AbilityName = power.Name };
    }

    // Coloca o summon do chefe na ordem pela iniciativa (sem mudar de quem é a vez).
    private static void InsertByInitiative(CombatState combat, Fighter summon)
    {
        var at = combat.Fighters.FindIndex(fighter => !(fighter.IsSummon && !fighter.IsBoss) && (fighter.Initiative ?? int.MinValue) < (summon.Initiative ?? 0));
        if (at < 0)
        {
            at = combat.Fighters.Count;
        }
        combat.Fighters.Insert(at, summon);
        if (at <= combat.TurnIndex && combat.Fighters.Count > 1)
        {
            combat.TurnIndex++;
        }
    }

    // Ataque que o summon vai usar: uma habilidade com EA (se der) ou o ataque básico.
    private static (string Name, string Notation, string Type, List<string> Statuses) SummonStrike(Fighter summon)
    {
        var affordable = summon.SummonAbilities.Where(ability => ability.EaCost <= summon.Ea).ToList();
        if (affordable.Count > 0 && (summon.WeaponDice.Length == 0 || RandomNumberGenerator.GetInt32(100) < SummonAbilityChancePercent))
        {
            var ability = affordable[RandomNumberGenerator.GetInt32(affordable.Count)];
            summon.Ea -= ability.EaCost;
            return (ability.Name, ability.Notation, ability.Kind, ability.StatusIds.ToList());
        }
        return (summon.WeaponName, summon.WeaponDice.Length > 0 ? summon.WeaponDice : "1", summon.WeaponType, summon.WeaponStatusIds.ToList());
    }

    // O dono (jogador) acertou: cada summon dele bate junto. Em área, cada um escolhe um
    // inimigo ao acaso. Summon que nasceu nesta rodada ainda não bate.
    private static void SummonsFollow(RoomState room, CombatState combat, Fighter owner, Fighter? target)
    {
        if (owner.IsBoss)
        {
            return;
        }
        foreach (var summon in combat.Fighters.Where(fighter => fighter.IsSummon && fighter.OwnerId == owner.Id && !fighter.Dead && fighter.Hp > 0
            && fighter.SummonedRound < combat.Round).ToList())
        {
            var victim = target;
            if (victim is null || victim.Dead || HpOf(room, victim) <= 0)
            {
                var enemies = Enemies(room, combat, owner);
                if (enemies.Count == 0)
                {
                    return;
                }
                victim = enemies[RandomNumberGenerator.GetInt32(enemies.Count)];
            }
            var strike = SummonStrike(summon);
            var raw = BossRoll(room, summon, strike.Notation, "damage", strike.Type, strike.Name).Total;
            var damage = Math.Max(0, SleepDamage(victim, raw) - ResistanceOf(room, victim, strike.Type));
            DamageFighter(room, combat, victim, damage, summon);
            WakeUp(victim);
            var hit = new CombatEvent("summonHit", summon.Id, victim.Id, damage) { AbilityName = strike.Name };
            if (strike.Statuses.Count > 0 && !victim.Dead)
            {
                var saved = combat.PendingStatusIds;
                var savedTurns = combat.PendingTauntTurns;
                combat.PendingStatusIds = strike.Statuses;
                combat.PendingTauntTurns = summon.WeaponTauntTurns;
                hit = WithStatuses(room, combat, summon, victim, hit);
                combat.PendingStatusIds = saved;
                combat.PendingTauntTurns = savedTurns;
            }
            combat.LastEvent = hit;
        }
    }

    // Vez de um summon de chefe: ataca um jogador (ou summon de jogador) ao acaso.
    private static void SummonAct(RoomState room, CombatState combat, Fighter summon)
    {
        var targets = Enemies(room, combat, summon);
        if (targets.Count == 0)
        {
            combat.LastEvent = new CombatEvent("passed", summon.Id, null, null);
            Advance(combat, room);
            return;
        }
        var target = TauntLock(room, combat, summon) is { } taunter && targets.Contains(taunter) ? taunter : PickSummonTarget(room, targets);
        combat.TargetId = target.Id;
        var strike = SummonStrike(summon);
        var (attack, natural) = BossRoll(room, summon, WithBonus(summon.AttackBonus), "attack", label: strike.Name);
        CountBossNatural(summon, natural ?? 0);
        var power = new Power { Id = "summon", Name = strike.Name, Kind = strike.Type, Notation = strike.Notation, StatusIds = strike.Statuses, TauntTurns = summon.WeaponTauntTurns };
        StartAttack(room, combat, summon, target, strike.Type, strike.Statuses, power, false, attack, natural);
    }

    // Totalmente ao acaso, mas quem tem menos vida tem um pouco menos de chance.
    private static Fighter PickSummonTarget(RoomState room, List<Fighter> targets)
    {
        if (targets.Count == 1)
        {
            return targets[0];
        }
        var lowest = targets.MinBy(target => HpOf(room, target));
        var weights = targets.Select(target => target == lowest ? 7 : 10).ToArray();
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

    // O mestre usa a invocação do chefe (o servidor cria os summons).
    public Task BossSummon(string powerId) => TurnAction((room, combat, current, actor) =>
    {
        if (!current.MasterSide || current.IsSummon || combat.Step != "act")
        {
            throw new HubException("WRONG_STEP");
        }
        var power = current.Powers.FirstOrDefault(candidate => candidate.Id == powerId && candidate.IsSummon) ?? throw new HubException("NO_ABILITY");
        UsePower(room, combat, current, null, power.Id, new List<string>());
        SpawnSummons(room, combat, current, power);
        EndAction(combat, room);
    });
}
