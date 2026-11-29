using System.Text.Json;

namespace RolagemRpg;

// Salas salvas: as criadas por um mestre com conta ficam em dados/salas/<código>.json
// (nome, configurações, dono e notas). Fechar o app tira a sala do ar, mas o mestre
// reabre com o mesmo código em "Minhas mesas". O chat e as rolagens não são salvos.
public static class RoomStore
{
    private static readonly object Gate = new();
    private static string Folder => Directory.CreateDirectory(Path.Combine(AppPaths.DataFolder, "salas")).FullName;

    private static string PathFor(string code) => Path.Combine(Folder, code + ".json");

    private static bool ValidCode(string code) => code.Length == 6 && code.All(char.IsLetterOrDigit);

    public static bool Exists(string code)
    {
        lock (Gate)
        {
            return ValidCode(code) && File.Exists(PathFor(code));
        }
    }

    public static SavedRoom? Load(string code)
    {
        lock (Gate)
        {
            return ValidCode(code) ? AccountStore.ReadJson<SavedRoom>(PathFor(code)) : null;
        }
    }

    public static void Save(SavedRoom room)
    {
        if (!ValidCode(room.Code))
        {
            return;
        }
        lock (Gate)
        {
            room.UpdatedUtc = DateTime.UtcNow;
            AccountStore.WriteAtomic(PathFor(room.Code), JsonSerializer.SerializeToUtf8Bytes(room, AccountStore.Json));
        }
    }

    public static void Delete(string code)
    {
        lock (Gate)
        {
            if (ValidCode(code) && File.Exists(PathFor(code)))
            {
                File.Delete(PathFor(code));
            }
        }
    }

    public static IReadOnlyList<SavedRoom> ByOwner(string accountId)
    {
        lock (Gate)
        {
            return Directory.EnumerateFiles(Folder, "*.json")
                .Select(path => AccountStore.ReadJson<SavedRoom>(path))
                .OfType<SavedRoom>()
                .Where(room => room.OwnerAccountId == accountId)
                .OrderByDescending(room => room.UpdatedUtc)
                .Take(50)
                .ToArray();
        }
    }
}

public sealed class SavedRoom
{
    public string Code { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public int MaxPlayers { get; set; } = 6;
    public bool IsPublic { get; set; }
    public bool AllowSpectators { get; set; } = true;
    public string OwnerAccountId { get; set; } = string.Empty;
    public List<RoomNote> Notes { get; set; } = new();
    // Notas secretas do mestre (aba Escudo): nunca vão para os jogadores.
    public string MasterNotes { get; set; } = string.Empty;
    // Sistema de ficha da mesa (só "abismo").
    public string System { get; set; } = "abismo";
    public DateTime UpdatedUtc { get; set; }
}

// Chefe pronto da biblioteca do mestre (fica na conta dele: dados/contas/<id>/chefes.json).
public sealed class BossTemplate
{
    public string Id { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public int Hp { get; set; } = 100;
    public int ReflexBonus { get; set; }
    public int ResistPhysical { get; set; }
    public int ResistMagic { get; set; }
    public int ResistPierce { get; set; }
    public string Note { get; set; } = string.Empty;
    // Combate: EA, ações por turno, arma principal (ataque básico com dano fixo),
    // perícias com bônus e habilidades (com máximo de usos no combate).
    public int Ea { get; set; }
    public int Actions { get; set; } = 1;
    public string WeaponName { get; set; } = string.Empty;
    // Dano da arma em dados (ex.: "2d8+4"). WeaponDamage é o formato antigo (dano fixo).
    public int WeaponDamage { get; set; }
    public string WeaponDice { get; set; } = string.Empty;
    // Status que a arma aplica ao acertar (sem limite) e turnos do Provocar.
    public List<string> WeaponStatusIds { get; set; } = new();
    public int WeaponTauntTurns { get; set; } = 1;
    // Status (de dano e Provocar) que não pegam neste chefe.
    public List<string> Immunities { get; set; } = new();
    public string WeaponType { get; set; } = "physical";
    public Dictionary<string, int> Skills { get; set; } = new();
    public List<Power> Powers { get; set; } = new();
    // Segunda fase (opcional): começa com a vida em X% ou menos.
    public BossPhase? Phase2 { get; set; }

    public static List<BossTemplate> Normalize(List<BossTemplate>? bosses) =>
        (bosses ?? new()).Where(boss => boss is not null).Take(60).Select(boss => new BossTemplate
        {
            Id = boss.Id is { Length: > 0 and <= 40 } id && id.All(char.IsLetterOrDigit) ? id : Guid.NewGuid().ToString("N"),
            Name = Sheet.Clean(boss.Name, 30),
            Hp = Math.Clamp(boss.Hp, 1, Sheet.MaxStatus),
            ReflexBonus = Math.Clamp(boss.ReflexBonus, -99, 99),
            ResistPhysical = Math.Clamp(boss.ResistPhysical, 0, 999),
            ResistMagic = Math.Clamp(boss.ResistMagic, 0, 999),
            ResistPierce = Math.Clamp(boss.ResistPierce, 0, 999),
            Note = Sheet.Clean(boss.Note, 300),
            Ea = Math.Clamp(boss.Ea, 0, Sheet.MaxStatus),
            Actions = Math.Clamp(boss.Actions, 1, 5),
            WeaponName = Sheet.Clean(boss.WeaponName, 30),
            WeaponDamage = 0,
            WeaponDice = Sheet.Clean((boss.WeaponDice ?? string.Empty).Replace(" ", string.Empty), 40) is { Length: > 0 } dice ? dice
                : boss.WeaponDamage > 0 ? Math.Clamp(boss.WeaponDamage, 0, Sheet.MaxStatus).ToString() : string.Empty,
            Immunities = Power.CleanStatuses(boss.Immunities),
            WeaponStatusIds = Power.CleanStatuses(boss.WeaponStatusIds),
            WeaponTauntTurns = Math.Clamp(boss.WeaponTauntTurns, 1, 10),
            Phase2 = boss.Phase2 is { Enabled: true } phase ? phase.Normalized() : null,
            WeaponType = Power.Kinds.Contains(boss.WeaponType) && boss.WeaponType != "recovery" ? boss.WeaponType : "physical",
            Skills = (boss.Skills ?? new())
                .Where(pair => Sheet.SkillList.Any(skill => skill.Id == pair.Key))
                .Take(12)
                .ToDictionary(pair => pair.Key, pair => Math.Clamp(pair.Value, -99, 99)),
            Powers = (boss.Powers ?? new()).Where(power => power is not null).Take(12)
                .Select(power => power.Normalized())
                .Where(power => power.Name.Length > 0 && power.Notation.Length > 0)
                .GroupBy(power => power.Id).Select(group => group.First())
                .ToList(),
        }).Where(boss => boss.Name.Length > 0).ToList();
}

// Nota da mesa: cartão com título e texto. Quem escreveu edita e apaga; o mestre apaga qualquer uma.
public sealed class RoomNote
{
    public string Id { get; set; } = string.Empty;
    public string AuthorAccountId { get; set; } = string.Empty;
    public string AuthorName { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public string Text { get; set; } = string.Empty;
    public long UpdatedAt { get; set; }
    // Fixada pelo mestre: fica no topo, na ordem em que foi fixada (0 = não fixada).
    public long PinnedAt { get; set; }
}

// Segunda fase do chefe: quando a vida cai até a porcentagem, ganha bônus de ataque e de
// dano, pode trocar o jeito de escolher alvos e libera as habilidades "só na fase 2".
public sealed class BossPhase
{
    public bool Enabled { get; set; }
    public int HpPercent { get; set; } = 50;
    public int AttackBonus { get; set; }
    public int DamageBonus { get; set; }
    // Vazio = mantém o modo atual.
    public string Targeting { get; set; } = string.Empty;

    public BossPhase Normalized() => new()
    {
        Enabled = true,
        HpPercent = Math.Clamp(HpPercent, 1, 99),
        AttackBonus = Math.Clamp(AttackBonus, -99, 99),
        DamageBonus = Math.Clamp(DamageBonus, -999, 999),
        Targeting = Targeting is "random" or "avoidWeak" or "mostDamage" ? Targeting : string.Empty,
    };
}
