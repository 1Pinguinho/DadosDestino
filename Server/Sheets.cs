namespace RolagemRpg;

// Fichas do sistema da mesa. Ficam na conta de cada jogador, no computador de quem
// hospeda (dados/contas/<id>/fichas.json). Tudo o que chega do site passa por
// Normalize(): textos cortados, números dentro dos limites, listas com tamanho máximo.
public sealed class SheetDocument
{
    public const int MaxSheets = 20;

    public int Version { get; set; }
    public string? ActiveId { get; set; }
    public List<Sheet> Sheets { get; set; } = new();

    public void Normalize()
    {
        // Só fichas do Abismo (as de outros sistemas saíram na 2.7 e são apagadas).
        Sheets = (Sheets ?? new()).Where(sheet => sheet is not null && (sheet.System ?? "abismo") == "abismo").Take(MaxSheets).ToList();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var sheet in Sheets)
        {
            sheet.Normalize();
            if (!seen.Add(sheet.Id))
            {
                sheet.Id = Guid.NewGuid().ToString("N");
                seen.Add(sheet.Id);
            }
        }
        if (ActiveId is null || !seen.Contains(ActiveId))
        {
            ActiveId = Sheets.FirstOrDefault()?.Id;
        }
    }

    public Sheet? Active => Sheets.FirstOrDefault(sheet => sheet.Id == ActiveId);
}

public sealed class Sheet
{
    // Perícia → atributo (igual à ficha do grupo). A ordem é a da ficha.
    public static readonly (string Id, string Attribute)[] SkillList =
    {
        ("acrobacia", "agl"), ("crime", "agl"), ("furtividade", "agl"), ("pilotagem", "agl"),
        ("pontaria", "agl"), ("reflexos", "agl"), ("luta", "agl"),
        ("atletismo", "for"),
        ("atualidades", "int"), ("magia", "int"), ("artes", "int"), ("enganacao", "int"),
        ("ciencias", "int"), ("investigacao", "int"), ("medicina", "int"), ("sobrevivencia", "int"),
        ("ferraria", "int"), ("tecnologia", "int"), ("armeiro", "int"),
        ("arcano", "pre"), ("intimidacao", "pre"), ("religiao", "pre"), ("vontade", "pre"),
        ("intuicao", "pre"), ("percepcao", "pre"), ("diplomacia", "pre"),
        ("fortitude", "con"),
    };
    public static readonly string[] AttributeIds = { "agl", "for", "int", "pre", "con" };
    public static readonly string[] QuickRollKinds = { "test", "attack", "physical", "magic", "pierce", "recovery" };
    public const int MaxStatus = 9999;
    public const int MinHp = -999;

    public string Id { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Age { get; set; } = string.Empty;
    public int Level { get; set; }
    public string Race { get; set; } = string.Empty;
    public StatBlock Hp { get; set; } = new();
    public StatBlock Ea { get; set; } = new();
    public StatBlock San { get; set; } = new();
    public Dictionary<string, AttributeValue> Attributes { get; set; } = new();
    public Dictionary<string, SkillValue> Skills { get; set; } = new();
    public Resistances Resist { get; set; } = new();
    public string Elements { get; set; } = string.Empty;
    public string ExtraElements { get; set; } = string.Empty;
    public int AbilityPoints { get; set; }
    public string Initiative { get; set; } = string.Empty;
    // Sistema da ficha (só "abismo"; fichas de outros sistemas são descartadas) e nomes
    // trocados pelo jogador (ex.: "stat.ea" → "Mana"). Sem entrada = nome padrão.
    public string System { get; set; } = "abismo";
    public Dictionary<string, string> Labels { get; set; } = new();
    public List<string> Effects { get; set; } = new();
    public List<string> Abilities { get; set; } = new();
    public List<string> Inventory { get; set; } = new();
    public List<QuickRoll> QuickRolls { get; set; } = new();
    // Habilidades prontas (ataques, magias e curas). O servidor confere EA, usos e recarga.
    public List<Power> Powers { get; set; } = new();
    // Itens (poção, arma, consumível, outro) com quantidade. ItemsRev sobe quando o servidor
    // mexe nos itens (usou no combate, recebeu do baú): um salvamento antigo não desfaz isso.
    public List<InventoryItem> Items { get; set; } = new();
    public int ItemsRev { get; set; }

    public int AttributeValue(string id) => Attributes.TryGetValue(id, out var value) ? value.Value : 0;

    public SystemDef Def() => SheetSystems.Abismo;

    // Teste da perícia: treinado + outros + metade do atributo (para baixo).
    public int SkillTest(string skillId)
    {
        var attribute = Def().Skills.FirstOrDefault(skill => skill.Id == skillId).Attribute;
        if (attribute is null)
        {
            return 0;
        }
        var skill = Skills.TryGetValue(skillId, out var value) ? value : new SkillValue();
        return skill.Trained + skill.Other + (int)Math.Floor(AttributeValue(attribute) / 2.0);
    }

    // Defesa no combate (Reflexos) e socorro (Medicina).
    public int ReflexTest() => SkillTest(Def().ReflexSkill);

    public int MedicineTest() => SkillTest(Def().MedicineSkill);

    public void Normalize()
    {
        Id = Clean(Id, 40);
        if (Id.Length == 0 || Id.Any(character => !char.IsLetterOrDigit(character) && character != '-'))
        {
            Id = Guid.NewGuid().ToString("N");
        }
        Name = Clean(Name, 40);
        Age = Clean(Age, 20);
        Level = Clamp(Level, 0, 999);
        Race = Clean(Race, 40);
        Hp = (Hp ?? new()).Normalized(MinHp);
        Ea = (Ea ?? new()).Normalized(0);
        San = (San ?? new()).Normalized(0);
        System = "abismo";
        var def = Def();
        Attributes = def.Attributes.ToDictionary(id => id, id =>
        {
            var value = Attributes?.GetValueOrDefault(id) ?? new AttributeValue { Value = def.AttributeDefault };
            return new AttributeValue { Value = Clamp(value.Value, -99, 99), Bonus = Clamp(value.Bonus, -99, 99) };
        });
        Skills = def.Skills.ToDictionary(skill => skill.Id, skill =>
        {
            var value = Skills?.GetValueOrDefault(skill.Id) ?? new SkillValue();
            return new SkillValue { Trained = Clamp(value.Trained, -99, 99), Other = Clamp(value.Other, -99, 99) };
        });
        Resist = new Resistances
        {
            Physical = Clamp(Resist?.Physical ?? 0, 0, 999),
            Magic = Clamp(Resist?.Magic ?? 0, 0, 999),
            Pierce = Clamp(Resist?.Pierce ?? 0, 0, 999),
        };
        Elements = Clean(Elements, 80);
        ExtraElements = Clean(ExtraElements, 80);
        AbilityPoints = Clamp(AbilityPoints, -999, 999);
        Initiative = Clean(Initiative, 30);
        Labels = (Labels ?? new())
            .Where(pair => pair.Key is { Length: > 0 and <= 40 } && pair.Key.All(character => char.IsAsciiLetterOrDigit(character) || character == '.'))
            .Select(pair => (pair.Key, Value: Clean(pair.Value, 30)))
            .Where(pair => pair.Value.Length > 0)
            .Take(80)
            .ToDictionary(pair => pair.Key, pair => pair.Value, StringComparer.Ordinal);
        Effects = CleanList(Effects);
        Abilities = CleanList(Abilities);
        Inventory = CleanList(Inventory);
        QuickRolls = (QuickRolls ?? new()).Where(roll => roll is not null).Take(24).Select(roll => new QuickRoll
        {
            Name = Clean(roll.Name, 30),
            Notation = Clean(roll.Notation, 60),
            Kind = QuickRollKinds.Contains(roll.Kind) ? roll.Kind : "test",
        }).Where(roll => roll.Name.Length > 0 && roll.Notation.Length > 0).ToList();
        Items = (Items ?? new()).Where(item => item is not null).Take(InventoryItem.MaxSheetItems)
            .Select(item => item.Normalized()).Where(item => item.Name.Length > 0)
            .GroupBy(item => item.Id).Select(group => group.First()).ToList();
        ItemsRev = Math.Max(0, ItemsRev);
        var powerIds = new HashSet<string>(StringComparer.Ordinal);
        Powers = (Powers ?? new()).Where(power => power is not null).Take(Power.MaxPowers)
            .Select(power => power.Normalized())
            .Where(power => power.Name.Length > 0 && (power.Notation.Length > 0 || power.Kind == "buff") && powerIds.Add(power.Id))
            .ToList();
    }

    private static List<string> CleanList(List<string>? items) =>
        (items ?? new()).Select(item => Clean(item, 120)).Where(item => item.Length > 0).Take(60).ToList();

    public static string Clean(string? text, int max)
    {
        var cleaned = new string((text ?? string.Empty).Where(character => !char.IsControl(character)).ToArray()).Trim();
        return cleaned.Length > max ? cleaned[..max] : cleaned;
    }

    public static int Clamp(int value, int min, int max) => Math.Min(max, Math.Max(min, value));
}

public sealed class StatBlock
{
    public int Max { get; set; }
    public int Current { get; set; }
    public int Other { get; set; }

    public StatBlock Normalized(int minCurrent)
    {
        var max = Sheet.Clamp(Max, 0, Sheet.MaxStatus);
        return new StatBlock
        {
            Max = max,
            Current = Sheet.Clamp(Current, minCurrent, max),
            Other = Sheet.Clamp(Other, -Sheet.MaxStatus, Sheet.MaxStatus),
        };
    }
}

public sealed class AttributeValue
{
    public int Value { get; set; }
    public int Bonus { get; set; }
}

public sealed class SkillValue
{
    public int Trained { get; set; }
    public int Other { get; set; }
}

public sealed class Resistances
{
    public int Physical { get; set; }
    public int Magic { get; set; }
    public int Pierce { get; set; }
}

public sealed class QuickRoll
{
    public string Name { get; set; } = string.Empty;
    public string Notation { get; set; } = string.Empty;
    public string Kind { get; set; } = "test";
}

// Habilidade criada pelo jogador. Ataques (físico, mágico ou perfuração) rolam o teste
// da perícia escolhida contra o alvo e depois o dano; magia não deixa o alvo se defender.
// Recuperação cura você, um aliado ou todos os jogadores (área), nunca um chefe.
public sealed class Power
{
    public const int MaxPowers = 30;
    public static readonly string[] Kinds = { "physical", "magic", "pierce", "recovery", "summon", "buff" };
    public static readonly string[] DamageStatusIds =
    {
        "queimando", "chamaInfernal", "sangrando", "hemorragia", "envenenado", "corroido",
        "eletrocutado", "congelamento", "necrose", "sobrecarga", "deterioracao", "ruptura",
    };
    // Status que dá para colocar numa habilidade (os de dano e o Provocar).
    public const string Taunt = "provocar";
    // Condições: efeitos sem dano (regras no combate).
    public static readonly string[] ConditionIds = { "atordoado", "cego", "amedrontado", "lento", "silenciado", "enfraquecido" };
    public static readonly string[] EffectIds = DamageStatusIds.Concat(ConditionIds).Append(Taunt).ToArray();

    // Lista de status limpa (só ids válidos, sem repetir).
    public static List<string> CleanStatuses(IEnumerable<string?>? ids) =>
        (ids ?? Array.Empty<string?>()).Where(id => id is not null && EffectIds.Contains(id)).Select(id => id!).Distinct().ToList();

    public string Id { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Kind { get; set; } = "physical";
    // Rolagem do dano (ou da cura), ex.: "2d8+3".
    public string Notation { get; set; } = string.Empty;
    // Perícia do teste de ataque (só ataques).
    public string Skill { get; set; } = "luta";
    public int EaCost { get; set; }
    // 0 = sem limite.
    public int UsesPerTurn { get; set; }
    // Turnos seus de espera depois de usar (0 = sem recarga).
    public int Cooldown { get; set; }
    // Status que o ataque aplica (sem limite). StatusId: fichas antigas (um só).
    public List<string> StatusIds { get; set; } = new();
    public string? StatusId { get; set; }
    // Provocar: por quantos turnos do alvo.
    public int TauntTurns { get; set; } = 1;
    // Recuperação: "hp" ou "ea", e "single" (você ou um aliado) ou "area" (todos os jogadores).
    // Ataque: "single" (um alvo), "multi" (vários escolhidos) ou "area" (todos os inimigos).
    public string RecoverStat { get; set; } = "hp";
    public string Area { get; set; } = "single";
    // Só chefes: quantas vezes no combate inteiro (0 = sem limite).
    public int MaxUses { get; set; }
    // Texto livre do jogador (o que a habilidade faz).
    public string Description { get; set; } = string.Empty;
    // Teste que o alvo rola para se defender (vazio = Reflexos). Se o alvo não tiver essa
    // perícia, rola d20 sem bônus.
    public string? DefenseSkill { get; set; }

    // Invocação: cria summons (só com Kind = "summon"). Notation = dano físico do summon.
    public SummonDef? Summon { get; set; }
    // Só chefes: carrega numa vez e solta na seguinte (aviso para todos).
    public bool Charge { get; set; }
    // Só chefes: só pode usar na segunda fase.
    public bool Phase2Only { get; set; }

    // Buff (Kind = "buff"): bônus numa perícia ("" nenhuma, "*" todas), bônus de dano e ações
    // a mais por turno, por alguns turnos de quem recebe. Vai em você, num aliado ou em todos.
    public string BuffSkill { get; set; } = string.Empty;
    public int BuffBonus { get; set; }
    public int BuffDamage { get; set; }
    public int BuffActions { get; set; }
    public int BuffTurns { get; set; } = 2;

    // Item do inventário de um chefe ou NPC (só existe no combate, nunca é salvo):
    // o item de origem e se ele gasta ao usar (poção e consumível).
    [System.Text.Json.Serialization.JsonIgnore]
    public string? ItemId { get; set; }

    [System.Text.Json.Serialization.JsonIgnore]
    public bool ItemConsumes { get; set; }

    [System.Text.Json.Serialization.JsonIgnore]
    public bool IsAttack => Kind is not ("recovery" or "summon" or "buff");

    [System.Text.Json.Serialization.JsonIgnore]
    public bool IsSummon => Kind == "summon";

    // Ataque em área: sempre acerta; cada alvo rola contra a DT (o total do atacante).
    [System.Text.Json.Serialization.JsonIgnore]
    public bool IsArea => IsAttack && Area is "area" or "multi";

    public Power Normalized()
    {
        var id = Sheet.Clean(Id, 40);
        if (id.Length == 0 || id.Any(character => !char.IsAsciiLetterOrDigit(character)))
        {
            id = Guid.NewGuid().ToString("N");
        }
        var kind = Kinds.Contains(Kind) ? Kind : "physical";
        return new Power
        {
            Id = id,
            Name = Sheet.Clean(Name, 30),
            Kind = kind,
            Notation = Sheet.Clean(Notation, 60),
            Skill = SheetSystems.CleanId(Skill) is { Length: > 0 } skill ? skill : kind switch { "magic" => "magia", "pierce" => "pontaria", _ => "luta" },
            EaCost = Sheet.Clamp(EaCost, 0, Sheet.MaxStatus),
            UsesPerTurn = Sheet.Clamp(UsesPerTurn, 0, 10),
            Cooldown = Sheet.Clamp(Cooldown, 0, 20),
            StatusIds = kind is "recovery" or "summon" or "buff" ? new List<string>() : CleanStatuses((StatusIds ?? new()).Append(StatusId)),
            StatusId = null,
            TauntTurns = Sheet.Clamp(TauntTurns, 1, 10),
            RecoverStat = RecoverStat == "ea" ? "ea" : "hp",
            Area = kind == "summon" ? "single" : Area == "area" ? "area" : Area == "multi" && kind is not ("recovery" or "summon" or "buff") ? "multi" : "single",
            BuffSkill = kind != "buff" ? string.Empty : BuffSkill == "*" ? "*" : Sheet.SkillList.Any(skill => skill.Id == BuffSkill) ? BuffSkill : string.Empty,
            BuffBonus = kind == "buff" ? Sheet.Clamp(BuffBonus, -20, 20) : 0,
            BuffDamage = kind == "buff" ? Sheet.Clamp(BuffDamage, -99, 99) : 0,
            BuffActions = kind == "buff" ? Sheet.Clamp(BuffActions, 0, 3) : 0,
            BuffTurns = Sheet.Clamp(BuffTurns, 1, 10),
            Summon = kind == "summon" ? (Summon ?? new SummonDef()).Normalized() : null,
            Charge = Charge && kind is not ("recovery" or "summon" or "buff"),
            Phase2Only = Phase2Only,
            MaxUses = Sheet.Clamp(MaxUses, 0, 99),
            Description = Sheet.Clean(Description, 300),
            DefenseSkill = (kind is "physical" or "pierce" || (kind == "magic" && Area is "area" or "multi")) &&SheetSystems.CleanId(DefenseSkill) is { Length: > 0 } defense ? defense : null,
        };
    }
}

// Summon criado por uma habilidade de invocação. Companheiro fica até morrer (ou o
// combate acabar); Invocação também some depois de algumas rodadas. O Reflexos é
// sempre metade do dono; com habilidades que gastam EA, a EA máxima é metade da do dono.
public sealed class SummonDef
{
    public const int MaxCount = 6;

    public string Name { get; set; } = string.Empty;
    public string Type { get; set; } = "companion";
    public int Count { get; set; } = 1;
    public int Hp { get; set; } = 10;
    public int Rounds { get; set; } = 3;
    // Ataque básico: tipo do dano e status (o dado é o Notation da habilidade).
    public string DamageType { get; set; } = "physical";
    public List<string> StatusIds { get; set; } = new();
    public int TauntTurns { get; set; } = 1;
    public List<SummonAbility> Abilities { get; set; } = new();

    public SummonDef Normalized() => new()
    {
        Name = Sheet.Clean(Name, 24),
        Type = Type == "invocation" ? "invocation" : "companion",
        Count = Sheet.Clamp(Count, 1, MaxCount),
        Hp = Sheet.Clamp(Hp, 1, Sheet.MaxStatus),
        Rounds = Sheet.Clamp(Rounds, 1, 20),
        DamageType = DamageType == "pierce" ? "pierce" : DamageType == "magic" ? "magic" : "physical",
        StatusIds = Power.CleanStatuses(StatusIds),
        TauntTurns = Sheet.Clamp(TauntTurns, 1, 10),
        Abilities = (Abilities ?? new()).Where(ability => ability is not null).Take(6).Select(ability => ability.Normalized())
            .Where(ability => ability.Name.Length > 0 && ability.Notation.Length > 0).ToList(),
    };
}

// Habilidade do summon (ex.: uma magia que gasta a EA dele). Sem EA, ele usa o ataque básico.
public sealed class SummonAbility
{
    public string Name { get; set; } = string.Empty;
    public string Notation { get; set; } = string.Empty;
    public string Kind { get; set; } = "magic";
    public int EaCost { get; set; }
    public List<string> StatusIds { get; set; } = new();

    public SummonAbility Normalized() => new()
    {
        Name = Sheet.Clean(Name, 30),
        Notation = Sheet.Clean((Notation ?? string.Empty).Replace(" ", string.Empty), 60),
        Kind = Kind is "physical" or "pierce" ? Kind : "magic",
        EaCost = Sheet.Clamp(EaCost, 0, Sheet.MaxStatus),
        StatusIds = Power.CleanStatuses(StatusIds),
    };
}
