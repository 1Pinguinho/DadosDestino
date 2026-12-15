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
    // Combate pronto armado: entra sozinho no próximo combate.
    public string? ArmedPresetId { get; set; }
    // Tempo da vez e da defesa (segundos; 0 = sem limite).
    public int TurnSeconds { get; set; } = 60;
    public int DefenseSeconds { get; set; } = 60;
    // Baú de loot (itens esperando dono) e se está liberado para os jogadores.
    public List<ChestEntry> Chest { get; set; } = new();
    public bool ChestOpen { get; set; }
    public int Pressure { get; set; }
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
    // Aba do Escudo: "boss" (chefe), "enemy" (inimigo comum) ou "npc" (aliado dos jogadores).
    public string Category { get; set; } = "boss";
    // Inventário: poções, armas e consumíveis que dá para usar no combate.
    public List<InventoryItem> Inventory { get; set; } = new();
    // Recompensa ao cair: itens que vão para o baú (o mestre entrega ou libera) e Fragmentos
    // Abissais (cada jogador da sala recebe essa quantidade). 0 = não deixa fragmento.
    public List<InventoryItem> Drops { get; set; } = new();
    public int Fragments { get; set; }
    // Fragmentos Dracônicos (dragão): cada jogador da sala recebe essa quantidade ao derrotá-lo.
    public int DragonFragments { get; set; }
    public const int MaxDrops = 10;

    public static readonly string[] Categories = { "boss", "enemy", "npc" };
    public const int MaxTemplates = 150;
    // Chefe tem vida e EA bem maiores que a ficha (os dragões chegam a 360.000).
    public const int MaxBossStatus = 999_999;

    public static List<BossTemplate> Normalize(List<BossTemplate>? bosses) =>
        (bosses ?? new()).Where(boss => boss is not null).Take(MaxTemplates).Select(boss => new BossTemplate
        {
            Id = boss.Id is { Length: > 0 and <= 40 } id && id.All(char.IsLetterOrDigit) ? id : Guid.NewGuid().ToString("N"),
            Name = Sheet.Clean(boss.Name, 30),
            Hp = Math.Clamp(boss.Hp, 1, MaxBossStatus),
            ReflexBonus = Math.Clamp(boss.ReflexBonus, -99, 99),
            ResistPhysical = Math.Clamp(boss.ResistPhysical, 0, 999),
            ResistMagic = Math.Clamp(boss.ResistMagic, 0, 999),
            ResistPierce = Math.Clamp(boss.ResistPierce, 0, 999),
            Note = Sheet.Clean(boss.Note, 300),
            Ea = Math.Clamp(boss.Ea, 0, MaxBossStatus),
            Actions = Math.Clamp(boss.Actions, 1, 5),
            WeaponName = Sheet.Clean(boss.WeaponName, 30),
            WeaponDamage = 0,
            WeaponDice = Sheet.Clean((boss.WeaponDice ?? string.Empty).Replace(" ", string.Empty), 40) is { Length: > 0 } dice ? dice
                : boss.WeaponDamage > 0 ? Math.Clamp(boss.WeaponDamage, 0, Sheet.MaxStatus).ToString() : string.Empty,
            Immunities = Power.CleanStatuses(boss.Immunities),
            WeaponStatusIds = Power.CleanStatuses(boss.WeaponStatusIds),
            WeaponTauntTurns = Math.Clamp(boss.WeaponTauntTurns, 1, 10),
            Phase2 = boss.Phase2 is { Enabled: true } phase ? phase.Normalized() : null,
            Category = Categories.Contains(boss.Category) ? boss.Category : "boss",
            Drops = (boss.Drops ?? new()).Where(item => item is not null).Take(MaxDrops)
                .Select(item => item.Normalized()).Where(item => item.Name.Length > 0).ToList(),
            Fragments = boss.Category == "npc" ? 0 : Math.Clamp(boss.Fragments, 0, 9),
            DragonFragments = boss.Category == "npc" ? 0 : Math.Clamp(boss.DragonFragments, 0, AbismoRules.MaxDragonFragments),
            Inventory = (boss.Inventory ?? new()).Where(item => item is not null).Take(InventoryItem.MaxItems)
                .Select(item => item.Normalized()).Where(item => item.Name.Length > 0)
                .GroupBy(item => item.Id).Select(group => group.First()).ToList(),
            WeaponType = Power.Kinds.Contains(boss.WeaponType) && boss.WeaponType != "recovery" ? boss.WeaponType : "physical",
            Skills = (boss.Skills ?? new())
                .Where(pair => Sheet.SkillList.Any(skill => skill.Id == pair.Key))
                .Take(12)
                .ToDictionary(pair => pair.Key, pair => Math.Clamp(pair.Value, -99, 99)),
            Powers = (boss.Powers ?? new()).Where(power => power is not null).Take(12)
                .Select(power => power.Normalized())
                .Where(power => power.Name.Length > 0 && (power.Notation.Length > 0 || power.Kind == "buff"))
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

// Item do inventário de um chefe ou NPC. Poção: cura vida ou EA (gasta ao usar, uma por
// turno, sem gastar a vez). Arma: ataque com o dado do item (não gasta). Consumível:
// ataque que gasta ao usar (bomba, faca de arremesso). Outro: só anotação.
// Só na ficha: Armadura (vestida, soma a Redução) e Remédio (tira status, Ação Simples).
public sealed class InventoryItem
{
    public const int MaxItems = 20;
    public const int MaxSheetItems = 60;
    public static readonly string[] Categories = { "potion", "weapon", "consumable", "other", "armor", "remedy", "accessory" };
    public const int MaxTraits = 18;
    public const int MaxNote = 160;

    public string Id { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Category { get; set; } = "potion";
    // Dado de dano (arma e consumível) ou de recuperação (poção), ex.: "2d6+2".
    public string Notation { get; set; } = string.Empty;
    public int Quantity { get; set; } = 1;
    // Poção: "hp" ou "ea". Arma e consumível: tipo do dano (sai da forma).
    public string RecoverStat { get; set; } = "hp";
    public string DamageType { get; set; } = "physical";
    // Arma e consumível: forma (decide o teste e o dano), atributo da arma corpo a corpo,
    // raridade (1 a 40) e dano-base. Notation é o dano final, já com o bônus de raridade.
    public string Form { get; set; } = string.Empty;
    public string Attribute { get; set; } = "both";
    public int Rarity { get; set; } = 1;
    public string BaseNotation { get; set; } = string.Empty;
    // Consumível: "single" (um alvo) ou "multi" (vários marcados: granada, com Reflexos para
    // metade). Arma e consumível: status que aplica ao acertar.
    public string Area { get; set; } = "single";
    public List<string> StatusIds { get; set; } = new();
    // Remédio: status que ele tira (todos os stacks).
    public List<string> Cures { get; set; } = new();
    // Efeito em texto (granada, particularidade da arma, passiva da armadura).
    public string Note { get; set; } = string.Empty;
    // Arma: família do Livro do Jogador (a passiva aparece na ficha; reforça em R10, R20 e R30).
    public string Family { get; set; } = string.Empty;
    // Armadura: Redução de cada tipo e se está vestida (vestida soma na Redução da ficha).
    public int ResistPhysical { get; set; }
    public int ResistMagic { get; set; }
    public int ResistPierce { get; set; }
    public bool Equipped { get; set; }
    // Armadura e acessório: parte do corpo (cabeça, torso, parte de baixo, botas, luva; pescoço,
    // bracelete, anel, rosto) e peso da armadura (leve, média, pesada). Family guarda a família
    // da armadura (couro, placas...) ou o tipo do acessório (colar, cachecol...).
    public string Slot { get; set; } = string.Empty;
    public string Weight { get; set; } = string.Empty;
    // Arma: elemento (rótulo do dano, do Livro do Jogador).
    public string Element { get; set; } = string.Empty;
    // Passivas e maldições (arma, armadura, acessório). Os efeitos o app aplica sozinho.
    public List<ItemTrait> Traits { get; set; } = new();
    // Arma: empunhadura (regra da casa): "light" (uma mão, serve para duas armas), "one" (uma
    // mão) ou "two" (duas mãos). Empunhada = Equipped, com Slot "main" ou "off" (a mão).
    public string Grip { get; set; } = string.Empty;

    // Teto da Redução total da armadura pela raridade (Livro do Mestre, seção 78):
    // +2 por nível até R20 (40) e +3 por nível de R21 a R40 (100).
    public static int ArmorBudget(int rarity)
    {
        var r = Math.Clamp(rarity, 1, AbismoRules.MaxRarity);
        return r <= 20 ? 2 * r : 40 + 3 * (r - 20);
    }

    [System.Text.Json.Serialization.JsonIgnore]
    public bool Usable => Category is "potion" or "weapon" or "consumable" && Notation.Length > 0;
    [System.Text.Json.Serialization.JsonIgnore]
    public bool Consumes => Category is "potion" or "consumable" or "remedy";

    public InventoryItem Normalized()
    {
        var category = Categories.Contains(Category) ? Category : "other";
        var notation = Sheet.Clean((Notation ?? string.Empty).Replace(" ", string.Empty), 40);
        var damageType = DamageType is "magic" or "pierce" ? DamageType : "physical";
        // Granada elemental: arremessada (Pontaria), mas o dano é mágico.
        var thrownMagic = category == "consumable" && Form == "ranged" && DamageType == "magic";
        // Item de antes da forma: sai do tipo de dano (perfuração é arma de fogo).
        var form = AbismoRules.WeaponForms.Contains(Form) ? Form
            : damageType switch { "magic" => "magic", "pierce" => "firearm", _ => "melee" };
        var rarity = Math.Clamp(Rarity, 1, AbismoRules.MaxRarity);
        var baseNotation = Sheet.Clean((BaseNotation ?? string.Empty).Replace(" ", string.Empty), 40);
        if (baseNotation.Length == 0)
        {
            baseNotation = notation;
        }
        if (category is "weapon" or "consumable")
        {
            damageType = thrownMagic ? "magic" : AbismoRules.FormDamageType(form);
            notation = AbismoRules.RarityNotation(baseNotation, rarity) is { Length: > 0 and <= 40 } final ? final : baseNotation;
        }
        else if (category is not ("armor" or "accessory"))
        {
            rarity = 1;
            baseNotation = notation;
        }
        var armor = category == "armor";
        var weaponItem = category == "weapon";
        var wearable = armor || category == "accessory";
        var grip = weaponItem ? (EquipRules.Grips.Contains(Grip) ? Grip : WeaponGrips.Of(Name, Family)) : string.Empty;
        var slot = armor ? (EquipRules.ArmorSlots.Contains(Slot) ? Slot : "torso")
            : category == "accessory" ? (EquipRules.AccessorySlots.Contains(Slot) ? Slot : "ring")
            : weaponItem && Equipped ? (grip == "two" || !EquipRules.Hands.Contains(Slot) ? "main" : Slot) : string.Empty;
        var traits = category is "weapon" or "armor" or "accessory"
            ? (Traits ?? new()).Where(trait => trait is not null).Select(trait => trait.Normalized()).Where(trait => trait.Name.Length > 0).ToList()
            : new List<ItemTrait>();
        var (maxPassives, maxCurses) = EquipRules.TraitLimits(rarity);
        traits = traits.Where(trait => !trait.Curse).Take(maxPassives).Concat(traits.Where(trait => trait.Curse).Take(maxCurses)).ToList();
        if (category == "weapon" && EquipRules.WeaponNotation(notation, traits) is { } withTraits)
        {
            notation = withTraits;
        }
        return new()
        {
            Id = Id is { Length: > 0 and <= 40 } id && id.All(char.IsAsciiLetterOrDigit) ? id : Guid.NewGuid().ToString("N"),
            Name = Sheet.Clean(Name, 30),
            Category = category,
            Notation = notation,
            Quantity = Math.Clamp(Quantity, 0, 99),
            RecoverStat = RecoverStat == "ea" ? "ea" : "hp",
            DamageType = damageType,
            Form = form,
            Attribute = AbismoRules.WeaponAttributes.Contains(Attribute) ? Attribute : "both",
            Rarity = rarity,
            BaseNotation = baseNotation,
            Area = category == "consumable" && Area == "multi" ? "multi" : "single",
            StatusIds = category is "weapon" or "consumable" ? Power.CleanStatuses(StatusIds).Where(id => id != Power.Taunt).Take(4).ToList() : new(),
            Cures = category == "remedy" ? Power.CleanStatuses(Cures).Where(id => Power.DamageStatusIds.Contains(id)).Take(6).ToList() : new(),
            Note = Sheet.Clean(Note, MaxNote),
            Family = category is "weapon" or "consumable" or "armor" or "accessory" ? Sheet.Clean(Family, 40) : string.Empty,
            ResistPhysical = armor ? Math.Clamp(ResistPhysical, 0, 999) : 0,
            ResistMagic = armor ? Math.Clamp(ResistMagic, 0, 999) : 0,
            ResistPierce = armor ? Math.Clamp(ResistPierce, 0, 999) : 0,
            Equipped = (wearable || weaponItem) && Equipped,
            Slot = slot,
            Weight = armor && EquipRules.Weights.Contains(Weight) ? Weight : armor ? "medium" : string.Empty,
            Element = category == "weapon" ? Sheet.Clean(Element, 30) : string.Empty,
            Traits = traits,
            Grip = grip,
        };
    }
}

// Combate pronto: chefes, inimigos e NPCs (com quantidade) que entram sozinhos quando o
// combate começa (se estiver armado na mesa). Fica na conta do mestre.
public sealed class CombatPreset
{
    public const int MaxPresets = 30;

    public string Id { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public List<PresetEntry> Entries { get; set; } = new();

    public static List<CombatPreset> Normalize(List<CombatPreset>? presets) =>
        (presets ?? new()).Where(preset => preset is not null).Take(MaxPresets).Select(preset => new CombatPreset
        {
            Id = preset.Id is { Length: > 0 and <= 40 } id && id.All(char.IsAsciiLetterOrDigit) ? id : Guid.NewGuid().ToString("N"),
            Name = Sheet.Clean(preset.Name, 40),
            Entries = (preset.Entries ?? new()).Where(entry => entry is not null && entry.TemplateId is { Length: > 0 and <= 40 })
                .GroupBy(entry => entry.TemplateId).Select(group => new PresetEntry { TemplateId = group.Key, Count = Math.Clamp(group.First().Count, 1, 6) })
                .Take(12).ToList(),
        }).Where(preset => preset.Name.Length > 0).GroupBy(preset => preset.Id).Select(group => group.First()).ToList();
}

public sealed class PresetEntry
{
    public string TemplateId { get; set; } = string.Empty;
    public int Count { get; set; } = 1;
}

// Item guardado no baú de loot da mesa (e de onde veio).
public sealed class ChestEntry
{
    public InventoryItem Item { get; set; } = new();
    public string From { get; set; } = string.Empty;
}
