namespace RolagemRpg;

// Efeito de uma passiva ou maldição de item (ou de uma passiva de raça), que o app aplica sozinho:
// skill (perícia K, ou "*" = todas), resist (physical/magic/pierce), max (hp/ea/san, só na ficha),
// dmg (arma: K = dado extra, V = dano fixo), atk (arma: teste de ataque), init (iniciativa),
// onhit (arma: status K quando o d20 der V ou mais), immune (não sofre o status K),
// light (a peça não conta como pesada).
public sealed record TraitFx(string T, string K, int V)
{
    public static readonly string[] Types = { "skill", "resist", "max", "dmg", "atk", "init", "onhit", "immune", "light" };
    private static readonly System.Text.RegularExpressions.Regex Dice = new(@"^[1-9]d(4|6|8|10|12|20)$");

    public TraitFx? Normalized()
    {
        var type = T ?? string.Empty;
        var key = K ?? string.Empty;
        var ok = type switch
        {
            "skill" => key == "*" || Sheet.SkillList.Any(skill => skill.Id == key),
            "resist" => key is "physical" or "magic" or "pierce",
            "max" => key is "hp" or "ea" or "san",
            "dmg" => key.Length == 0 || Dice.IsMatch(key),
            "onhit" or "immune" => Power.EffectIds.Contains(key),
            "atk" or "init" or "light" => true,
            _ => false,
        };
        if (!ok)
        {
            return null;
        }
        var limit = type switch { "max" => 500, "resist" => 99, "onhit" => 20, _ => 20 };
        return new TraitFx(type, type is "atk" or "init" or "light" ? string.Empty : key, Math.Clamp(V, -limit, limit));
    }
}

// Passiva ou maldição escrita no item: nome, regra e os efeitos que o app aplica.
public sealed class ItemTrait
{
    public const int MaxFx = 4;
    public string Name { get; set; } = string.Empty;
    public string Text { get; set; } = string.Empty;
    public bool Curse { get; set; }
    public List<TraitFx> Fx { get; set; } = new();

    public ItemTrait Normalized() => new()
    {
        Name = Sheet.Clean(Name, 40),
        Text = Sheet.Clean(Text, 200),
        Curse = Curse,
        Fx = (Fx ?? new()).Where(fx => fx is not null).Select(fx => fx.Normalized()).OfType<TraitFx>().Take(MaxFx).ToList(),
    };
}

// Regras de equipamento (regra da casa, Livro do Mestre, Parte VIII).
public static class EquipRules
{
    // Quantas peças cabem em cada parte do corpo.
    public static readonly Dictionary<string, int> SlotCounts = new()
    {
        ["head"] = 1, ["torso"] = 1, ["legs"] = 1, ["feet"] = 1, ["hands"] = 2,
        ["neck"] = 1, ["wrist"] = 1, ["ring"] = 5, ["face"] = 1,
    };
    public static readonly string[] ArmorSlots = { "head", "torso", "legs", "feet", "hands" };
    public static readonly string[] AccessorySlots = { "neck", "wrist", "ring", "face" };
    public static readonly string[] Weights = { "light", "medium", "heavy" };
    // Mãos: arma empunhada na mão principal ou na secundária (duas mãos ocupa as duas).
    public static readonly string[] Hands = { "main", "off" };
    public static readonly string[] Grips = { "light", "one", "two" };
    // Duas armas leves: um ataque só, com 3/4 do dano das armas (status, crítico e o resto inteiros).
    public const int DualNum = 3, DualDen = 4;

    public static bool Wielded(InventoryItem item) => item.Category == "weapon" && item.Equipped && Hands.Contains(item.Slot);

    // Uma arma por mão; arma de duas mãos fica na principal e tira a da secundária.
    public static void EnforceHands(IEnumerable<InventoryItem> items)
    {
        InventoryItem? main = null, off = null;
        foreach (var item in items.Where(Wielded))
        {
            if (item.Grip == "two")
            {
                item.Slot = "main";
            }
            ref var hand = ref (item.Slot == "main" ? ref main : ref off);
            if (hand is null)
            {
                hand = item;
            }
            else
            {
                item.Equipped = false;
                item.Slot = string.Empty;
            }
        }
        if (main is { Grip: "two" } && off is not null)
        {
            off.Equipped = false;
            off.Slot = string.Empty;
        }
    }

    // As duas armas leves empunhadas (principal e secundária), para o ataque duplo.
    public static (InventoryItem Main, InventoryItem Off)? DualPair(IEnumerable<InventoryItem> items)
    {
        var list = items.Where(item => Wielded(item) && item.Grip == "light" && item.Notation.Length > 0).ToList();
        return list.FirstOrDefault(item => item.Slot == "main") is { } main && list.FirstOrDefault(item => item.Slot == "off") is { } off
            ? (main, off) : null;
    }

    // Foco: arma mágica empunhada (catalisador, grimório, cajado arcano); vale a de maior raridade.
    public static InventoryItem? Focus(IEnumerable<InventoryItem> items) =>
        items.Where(item => Wielded(item) && item.Form == "magic").OrderByDescending(item => item.Rarity).FirstOrDefault();

    // Magia de dano com foco: metade do bônus de raridade do foco (DA e fixo, para baixo).
    public static (int Dice, int Flat) FocusBonus(int rarity) => (((rarity - 1) / 4) / 2, rarity - 1);

    public static string FocusNotation(string notation, IEnumerable<InventoryItem> items)
    {
        var list = items as ICollection<InventoryItem> ?? items.ToList();
        if (Focus(list) is not { } focus)
        {
            return notation;
        }
        var (dice, flat) = focus.Rarity > 1 ? FocusBonus(focus.Rarity) : (0, 0);
        // Galho da Árvore do Mundo (ou outro pedaço da Yggdrasil) como foco: a união entra nas magias também.
        if (focus.Family == YggFamily)
        {
            var (unionDice, unionFlat) = YggUnion(list);
            dice += unionDice;
            flat += unionFlat;
        }
        return dice + flat == 0 ? notation
            : AbismoRules.AddDice(notation, dice, flat) is { Length: > 0 and <= 80 } result ? result : notation;
    }

    // Pedaços da Yggdrasil (Livro do Mestre, seção 81): as peças se unem. Conta as peças diferentes
    // que o personagem tem (vestidas, empunhadas ou na mochila) e dá o bônus da tabela do livro às
    // armas da Yggdrasil empunhadas e, com o galho mágico como foco, às magias de dano.
    public const string YggFamily = "Pedaços da Yggdrasil";
    private static readonly (int Dice, int Flat)[] YggBonus = { (0, 0), (1, 0), (2, 0), (3, 2), (4, 4), (5, 6), (6, 10), (8, 15) };

    // As peças crescem com quem as carrega: raridade igual ao nível até o 40; do 41 ao 100, +1 a
    // cada 6 níveis (R50 no 100). O dano sai do dano-base e a Redução do teto da peça (pesada),
    // dividida 2:1:1 entre física, mágica e perfuração.
    public static int YggRarity(int level) =>
        Math.Clamp(level <= AbismoRules.BaseMaxLevel ? level : AbismoRules.BaseMaxLevel + (level - AbismoRules.BaseMaxLevel) / 6, 1, AbismoRules.MaxRarity);

    public static void ScaleYggdrasil(List<InventoryItem> items, int level)
    {
        var rarity = YggRarity(level);
        for (var index = 0; index < items.Count; index++)
        {
            var item = items[index];
            if (item.Family != YggFamily || item.Rarity == rarity)
            {
                continue;
            }
            item.Rarity = rarity;
            if (item.Category == "armor")
            {
                var total = PieceBudget(rarity, item.Slot);
                item.ResistMagic = total / 4;
                item.ResistPierce = total / 4;
                item.ResistPhysical = total - 2 * (total / 4);
            }
            items[index] = item.Normalized();
        }
    }

    public static int YggPieces(IEnumerable<InventoryItem> items) =>
        Math.Min(7, items.Where(item => item.Family == YggFamily).Select(item => item.Name).Distinct().Count());

    // A união cresce com as peças: o bônus da tabela vale inteiro em R50 (nível 100) e, abaixo,
    // na proporção da raridade (arredondada). Ex.: 7/7 em R40 = +6 DA +12; em R10 = +2 DA +3.
    public static (int Dice, int Flat) YggUnion(IEnumerable<InventoryItem> items)
    {
        var list = items.Where(item => item.Family == YggFamily).ToList();
        var (dice, flat) = YggBonus[YggPieces(list)];
        var rarity = list.Count == 0 ? 0 : list.Max(item => item.Rarity);
        return ((dice * rarity + 25) / 50, (flat * rarity + 25) / 50);
    }

    public static string UnionNotation(string notation, InventoryItem item, IEnumerable<InventoryItem> items)
    {
        if (item.Family != YggFamily)
        {
            return notation;
        }
        var (dice, flat) = YggUnion(items);
        return dice + flat == 0 ? notation
            : AbismoRules.AddDice(notation, dice, flat) is { Length: > 0 and <= 80 } result ? result : notation;
    }

    // Passivas e maldições por peça: 7 e 5; do Épico (R16) para cima, 10 e 8.
    public static (int Passives, int Curses) TraitLimits(int rarity) => rarity >= 16 ? (10, 8) : (7, 5);

    // Parte do teto de Redução do conjunto: torso 4/10, parte de baixo e cabeça 2/10, botas 1/10,
    // cada luva 1/20 (o par, 1/10). Um conjunto completo soma o teto da raridade.
    public static (int Num, int Den) Share(string slot) => slot switch
    {
        "torso" => (4, 10),
        "head" or "legs" => (2, 10),
        "feet" => (1, 10),
        "hands" => (1, 20),
        _ => (1, 1),
    };

    public static int PieceBudget(int rarity, string slot)
    {
        var (num, den) = Share(slot);
        return Math.Max(1, (InventoryItem.ArmorBudget(rarity) * num * 2 + den) / (2 * den));
    }

    public static IEnumerable<InventoryItem> Worn(IEnumerable<InventoryItem> items) =>
        items.Where(item => item.Category is "armor" or "accessory" && item.Equipped);

    // Tira o "vestido" das peças que passam do que cabe na parte do corpo (fica a primeira).
    public static void EnforceSlots(IEnumerable<InventoryItem> items)
    {
        var used = new Dictionary<string, int>();
        foreach (var item in Worn(items))
        {
            var count = used.GetValueOrDefault(item.Slot) + 1;
            if (count > SlotCounts.GetValueOrDefault(item.Slot, 1))
            {
                item.Equipped = false;
            }
            else
            {
                used[item.Slot] = count;
            }
        }
    }

    // Efeitos que valem: passivas e maldições das peças vestidas e das armas empunhadas.
    private static IEnumerable<TraitFx> ItemFx(IEnumerable<InventoryItem> items) =>
        items.Where(item => (item.Category is "armor" or "accessory" && item.Equipped) || Wielded(item))
            .SelectMany(item => item.Traits.SelectMany(trait => trait.Fx));

    // Bônus de conjunto (3 e 5 peças da mesma família) e penalidades das peças pesadas.
    private static IEnumerable<TraitFx> SetFx(IEnumerable<InventoryItem> items)
    {
        var armor = Worn(items).Where(item => item.Category == "armor").ToList();
        foreach (var group in armor.GroupBy(item => item.Family))
        {
            if (EquipmentCatalog.Families.TryGetValue(group.Key, out var family))
            {
                var count = group.Count();
                foreach (var fx in (count >= 3 ? family.Set3 : Array.Empty<TraitFx>()).Concat(count >= 5 ? family.Set5 : Array.Empty<TraitFx>()))
                {
                    yield return fx;
                }
            }
        }
        bool Heavy(InventoryItem item) => item.Weight == "heavy" && !item.Traits.Any(trait => trait.Fx.Any(fx => fx.T == "light"));
        var loud = armor.Count(item => Heavy(item) && !(EquipmentCatalog.Families.TryGetValue(item.Family, out var family) && family.Quiet));
        if (loud > 0)
        {
            yield return new TraitFx("skill", "furtividade", -Math.Min(3, loud));
        }
        if (armor.Any(item => item.Slot == "torso" && Heavy(item)))
        {
            yield return new TraitFx("skill", "reflexos", -1);
        }
    }

    // Bônus de perícia dos equipamentos: das passivas vale só a maior de cada perícia (não se
    // somam); maldições, conjunto e penalidades sempre somam.
    public static int SkillBonus(IEnumerable<InventoryItem> items, string skillId)
    {
        var list = items as IReadOnlyCollection<InventoryItem> ?? items.ToList();
        var fx = ItemFx(list).Where(fx => fx.T == "skill" && (fx.K == skillId || fx.K == "*")).ToList();
        var best = fx.Where(fx => fx.V > 0).Select(fx => fx.V).DefaultIfEmpty(0).Max();
        var penalty = fx.Where(fx => fx.V < 0).Sum(fx => fx.V);
        return best + penalty + SetFx(list).Where(fx => fx.T == "skill" && fx.K == skillId).Sum(fx => fx.V);
    }

    public static int Resist(IEnumerable<InventoryItem> items, string kind)
    {
        var list = items as IReadOnlyCollection<InventoryItem> ?? items.ToList();
        return ItemFx(list).Concat(SetFx(list)).Where(fx => fx.T == "resist" && fx.K == kind).Sum(fx => fx.V);
    }

    public static bool Immune(IEnumerable<InventoryItem> items, string statusId) =>
        ItemFx(items).Any(fx => fx.T == "immune" && fx.K == statusId && fx.V > 0);

    // Dano final da arma com as passivas: dano fixo soma no número, dado extra entra no fim.
    // Ex.: "3d10+17" com +2 e +1d4 = "3d10+19+1d4". null se não couber ou não der para ler.
    public static string? WeaponNotation(string notation, IEnumerable<ItemTrait> traits)
    {
        var fx = traits.SelectMany(trait => trait.Fx).Where(fx => fx.T == "dmg").ToList();
        if (fx.Count == 0)
        {
            return notation;
        }
        var flat = fx.Where(fx => fx.K.Length == 0).Sum(fx => fx.V);
        var result = flat == 0 ? notation : AbismoRules.AddDice(notation, 0, flat);
        if (result is null)
        {
            return null;
        }
        foreach (var dice in fx.Where(fx => fx.K.Length > 0).Select(fx => fx.K))
        {
            result += "+" + dice;
        }
        return result.Length <= 40 ? result : null;
    }
}
