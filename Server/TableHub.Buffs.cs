using System.Security.Cryptography;
using Microsoft.AspNetCore.SignalR;

namespace RolagemRpg;

// Buffs: habilidade que dá, por alguns turnos de quem recebe, bônus numa perícia (ou em
// todas), bônus de dano e ações a mais por turno. Usar gasta a vez (ou uma ação). O mesmo
// buff de novo renova a duração. O bônus de perícia entra no total do ataque, da defesa e
// da Medicina; o de dano entra antes do crítico e da resistência.
public sealed partial class TableHub
{
    private sealed class ActiveBuff
    {
        public string PowerId { get; init; } = string.Empty;
        public string Name { get; init; } = string.Empty;
        public string Skill { get; init; } = string.Empty;
        public int Bonus { get; init; }
        public int Damage { get; init; }
        public int Actions { get; init; }
        // Imbuimento: dado a mais no dano dos ataques de arma (e de qual elemento).
        public string Dice { get; init; } = string.Empty;
        public string Element { get; init; } = string.Empty;
        public int TurnsLeft { get; set; }
        // Recebeu na própria vez: essa vez não conta.
        public bool Fresh { get; set; }
    }

    private static int SkillBuff(Fighter fighter, string? skill) =>
        fighter.Buffs.Where(buff => buff.Skill == "*" || (skill is not null && buff.Skill == skill)).Sum(buff => buff.Bonus);

    private static int DamageBuff(Fighter fighter) => fighter.Buffs.Sum(buff => buff.Damage);

    private static int ExtraActions(Fighter fighter) => fighter.Buffs.Sum(buff => buff.Actions);

    // Dados de imbuimento ativos (um por buff), para somar no dano de um ataque de arma.
    private static string ImbueDice(Fighter fighter) =>
        string.Concat(fighter.Buffs.Where(buff => buff.Dice.Length > 0).Select(buff => "+" + buff.Dice));

    // Ataque de arma (recebe o imbuimento): arma do chefe, arma do inventário e técnicas
    // físicas ou de perfuração. Magia pura e consumível (granada, faca de arremesso) não.
    private static bool IsWeaponAttack(Power? power, bool weapon) =>
        weapon || (power is not null && (power.ItemId is not null ? !power.ItemConsumes : power.Kind is "physical" or "pierce"));

    private static string WithImbue(Fighter fighter, string notation, Power? power, bool weapon) =>
        IsWeaponAttack(power, weapon) && ImbueDice(fighter) is { Length: > 0 } extra && notation.Length + extra.Length <= 80 ? notation + extra : notation;

    // Fim da vez de quem tem buffs: conta um turno.
    private static void TickBuffs(Fighter fighter)
    {
        foreach (var buff in fighter.Buffs.ToList())
        {
            if (buff.Fresh)
            {
                buff.Fresh = false;
                continue;
            }
            if (--buff.TurnsLeft <= 0)
            {
                fighter.Buffs.Remove(buff);
            }
        }
    }

    // Aliados que dá para buffar (do mesmo lado, de pé).
    private static List<Fighter> Allies(RoomState room, CombatState combat, Fighter caster) =>
        combat.Fighters.Where(fighter => fighter.IsBoss == caster.IsBoss && !fighter.Dead && !IsDown(room, fighter) && HpOf(room, fighter) > 0).ToList();

    private static void ApplyBuff(RoomState room, CombatState combat, Fighter caster, Power power, Fighter? target)
    {
        var targets = power.Area == "area" ? Allies(room, combat, caster) : new List<Fighter> { target ?? caster };
        foreach (var fighter in targets)
        {
            fighter.Buffs.RemoveAll(buff => buff.PowerId == power.Id);
            var extra = power.BuffActions;
            fighter.Buffs.Add(new ActiveBuff
            {
                PowerId = power.Id,
                Name = power.Name,
                Skill = power.BuffSkill,
                Bonus = power.BuffBonus,
                Damage = power.BuffDamage,
                Actions = extra,
                Dice = power.BuffDice,
                Element = power.BuffElement,
                TurnsLeft = power.BuffTurns,
                Fresh = fighter == combat.Current,
            });
            // Ação a mais: quem recebe na própria vez já ganha nesta vez.
            if (extra > 0 && fighter == combat.Current && fighter != caster)
            {
                fighter.ActionsLeft += extra;
            }
            else if (extra > 0 && fighter == caster)
            {
                caster.ActionsLeft += extra;
            }
        }
        combat.LastEvent = new CombatEvent("buff", caster.Id, power.Area == "area" ? null : (target ?? caster).Id, targets.Count) { AbilityName = power.Name };
        EndAction(combat, room);
    }

    // Jogador usa um buff da ficha (na vez dele). Sem alvo = em você.
    public Task UseBuff(string powerId, string? targetId) => TurnAction((room, combat, current, actor) =>
    {
        if (combat.Step != "act" || current.MasterSide || current.IsSummon)
        {
            throw new HubException("WRONG_STEP");
        }
        var preview = FindPower(actor, powerId);
        if (preview.Kind != "buff")
        {
            throw new HubException("INVALID_REQUEST");
        }
        var target = BuffTarget(room, combat, current, targetId);
        var changed = new List<string>();
        var power = UsePower(room, combat, current, actor, powerId, changed);
        foreach (var accountId in changed)
        {
            combat.ChangedAccounts.Add(accountId);
        }
        ApplyBuff(room, combat, current, power, target);
    });

    // Mestre usa o buff do chefe ou NPC da vez.
    public Task BossBuff(string powerId, string? targetId) => TurnAction((room, combat, current, actor) =>
    {
        if (!current.MasterSide || combat.Step != "act")
        {
            throw new HubException("WRONG_STEP");
        }
        var power = current.Powers.FirstOrDefault(candidate => candidate.Id == powerId && candidate.Kind == "buff") ?? throw new HubException("NO_ABILITY");
        var target = BuffTarget(room, combat, current, targetId);
        UsePower(room, combat, current, null, power.Id, new List<string>());
        ApplyBuff(room, combat, current, power, target);
    });

    private static Fighter BuffTarget(RoomState room, CombatState combat, Fighter caster, string? targetId)
    {
        if (string.IsNullOrEmpty(targetId))
        {
            return caster;
        }
        var target = combat.Fighters.FirstOrDefault(fighter => fighter.Id == targetId || (fighter.PlayerId == targetId && !fighter.IsSummon))
            ?? throw new HubException("TARGET_UNAVAILABLE");
        return Allies(room, combat, caster).Contains(target) ? target : throw new HubException("TARGET_UNAVAILABLE");
    }

    // Automático: usa um buff que ainda não está ativo (em si mesmo, ou em todos).
    private static bool AutoBuff(RoomState room, CombatState combat, Fighter boss, List<Power> usable)
    {
        var buff = usable.FirstOrDefault(power => power.Kind == "buff" && !boss.Buffs.Any(active => active.PowerId == power.Id));
        if (buff is null || RandomNumberGenerator.GetInt32(100) >= 60)
        {
            return false;
        }
        UsePower(room, combat, boss, null, buff.Id, new List<string>());
        ApplyBuff(room, combat, boss, buff, boss);
        return true;
    }
}

public sealed record BuffView(string Name, string Skill, int Bonus, int Damage, int Actions, int TurnsLeft, string Dice = "", string Element = "");
