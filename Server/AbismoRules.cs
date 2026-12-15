namespace RolagemRpg;

// Contas da ficha do Além do Abismo (Livro do Jogador, Parte I). O site faz as mesmas
// contas em site/src/rules.js; as duas precisam ficar iguais.
public static class AbismoRules
{
    // Nível máximo normal: 40 (cada nível gasta 1 Fragmento Abissal). Do 41 ao 100, cada nível gasta
    // 1 Fragmento Dracônico, que só cai de dragões derrotados.
    public const int BaseMaxLevel = 40;
    public const int MaxLevel = 100;
    public const int MaxDragonFragments = MaxLevel - BaseMaxLevel;
    public const int MaxQuickRests = 3;

    // Metade arredondada para baixo (também para números negativos).
    public static int Half(int value) => (int)Math.Floor(value / 2.0);

    // Vida máxima = 25 + 5 x nível + 5 x Constituição + 2 x Fortitude (pontos treinados) + Outros.
    public static int HpFormula(Sheet sheet) =>
        25 + 5 * sheet.Level + 5 * sheet.AttributeTotal("con") + 2 * sheet.Trained("fortitude");

    // EA máxima = 20 + 5 x nível + 2 x Inteligência + 2 x Presença + metade de Magia + metade de Arcano.
    public static int EaFormula(Sheet sheet) =>
        20 + 5 * sheet.Level + 2 * sheet.AttributeTotal("int") + 2 * sheet.AttributeTotal("pre")
        + Half(sheet.Trained("magia")) + Half(sheet.Trained("arcano"));

    // Sanidade começa em 100.
    public static int SanFormula(Sheet _) => 100;

    // Pontos do nível: perícia (7, +3 a cada 2 níveis), atributo (3, +1 a cada 5) e habilidade (+1 a cada 5).
    public static int SkillPoints(int level) => 7 + 3 * (Math.Max(0, level) / 2);

    public static int AttributePoints(int level) => 3 + Math.Max(0, level) / 5;

    public static int AbilityPoints(int level) => Math.Max(0, level) / 5;

    // Limite de atributo: metade do nível para cima, no mínimo 1.
    public static int AttributeLimit(int level) => Math.Max(1, (Math.Max(0, level) + 1) / 2);

    // Limite de perícia: 4 + metade do nível + metade do atributo relacionado.
    public static int SkillLimit(int level, int attribute) => 4 + Math.Max(0, level) / 2 + Half(attribute);

    // ---------- armas (Livro do Jogador, Arsenal; Livro do Mestre, Raridade) ----------

    // Forma da arma: corpo a corpo (Luta), à distância (Pontaria, físico), de fogo (Pontaria,
    // perfuração) ou mágica (Magia).
    public static readonly string[] WeaponForms = { "melee", "ranged", "firearm", "magic" };
    // Atributo da arma corpo a corpo: Força, Agilidade ou "Força ou Agilidade" (a melhor Luta).
    public static readonly string[] WeaponAttributes = { "for", "agl", "both" };
    public const int MaxRarity = 50;

    public static string FormDamageType(string form) => form switch { "firearm" => "pierce", "magic" => "magic", _ => "physical" };

    // A melhor das duas Lutas (empate: Agilidade, a "luta" de antes).
    public static string BestFight(Func<string, int> test) => test("lutafor") > test("luta") ? "lutafor" : "luta";

    // Perícia do ataque sem arma da ficha (ataque comum, arma do chefe): pelo tipo de dano.
    public static string AttackSkill(string type, Func<string, int> test) =>
        type switch { "magic" => "magia", "pierce" => "pontaria", _ => BestFight(test) };

    public static string WeaponSkill(string form, string attribute, Func<string, int> test) => form switch
    {
        "ranged" or "firearm" => "pontaria",
        "magic" => "magia",
        _ => attribute switch { "for" => "lutafor", "agl" => "luta", _ => BestFight(test) },
    };

    // Bônus de raridade: +2 de dano fixo por nível acima de 1 e +1 DA nos níveis 5, 9, 13 ... 37.
    // O DA é o maior dado do dano-base. Devolve null quando o dano-base não é só dados e números.
    public static string? RarityNotation(string baseNotation, int rarity)
    {
        rarity = Math.Clamp(rarity, 1, MaxRarity);
        return rarity == 1
            ? (baseNotation ?? string.Empty).Replace(" ", string.Empty).ToLowerInvariant()
            : AddDice(baseNotation, (rarity - 1) / 4, 2 * (rarity - 1));
    }

    // Soma dados do maior tipo presente (o DA) e um valor fixo a uma rolagem de dados e números.
    // Ex.: AddDice("1d10+1", 2, 16) = "3d10+17". null quando há algo além de dados e números.
    public static string? AddDice(string notation, int extraDice, int extraFlat)
    {
        var text = (notation ?? string.Empty).Replace(" ", string.Empty).ToLowerInvariant();
        var terms = new List<(int Sign, int Count, int Sides)>();
        var constant = 0;
        var position = 0;
        foreach (System.Text.RegularExpressions.Match match in WeaponTerm.Matches(text))
        {
            if (match.Index != position || (position > 0 && match.Groups[1].Length == 0))
            {
                return null;
            }
            position = match.Index + match.Length;
            var sign = match.Groups[1].Value == "-" ? -1 : 1;
            if (match.Groups[3].Success)
            {
                var count = match.Groups[2].Length > 0 ? int.Parse(match.Groups[2].Value) : 1;
                terms.Add((sign, count, int.Parse(match.Groups[3].Value)));
            }
            else
            {
                constant += sign * int.Parse(match.Groups[4].Value);
            }
        }
        if (position != text.Length || position == 0)
        {
            return null;
        }
        constant += extraFlat;
        var biggest = terms.Where(term => term.Sign > 0).Select(term => term.Sides).DefaultIfEmpty(0).Max();
        var index = terms.FindIndex(term => term.Sign > 0 && term.Sides == biggest);
        if (index >= 0)
        {
            terms[index] = (1, terms[index].Count + extraDice, biggest);
        }
        var parts = terms.Select((term, i) => (term.Sign < 0 ? "-" : i > 0 ? "+" : string.Empty) + $"{term.Count}d{term.Sides}").ToList();
        if (constant != 0 || parts.Count == 0)
        {
            parts.Add(parts.Count == 0 ? constant.ToString() : constant > 0 ? $"+{constant}" : constant.ToString());
        }
        return string.Concat(parts);
    }

    // ---------- habilidades (Livro do Jogador, Modelo oficial; Livro do Mestre, Custos-base) ----------

    // Escalonamento: a cada ScaleEvery EA adicionais, +ScaleDice dados (do maior tipo do dano),
    // até ScaleLimit de EA adicional. EA extra só aumenta os dados.
    public static bool ExtraEaAllowed(Power power, int extraEa) =>
        extraEa == 0 || (power.ScaleEvery > 0 && extraEa > 0 && extraEa % power.ScaleEvery == 0 && extraEa <= power.ScaleLimit);

    public static string? ScaledNotation(Power power, int extraEa) =>
        extraEa <= 0 || power.ScaleEvery <= 0 ? power.Notation : AddDice(power.Notation, extraEa / power.ScaleEvery * power.ScaleDice, 0);

    // Custo-base recomendado pelo nível da habilidade (Livro do Mestre, tabela 91).
    public static (int Min, int Max)? AbilityCostRange(int level) => level switch
    {
        <= 0 => null,
        <= 4 => (4, 8),
        <= 9 => (8, 14),
        <= 14 => (14, 24),
        <= 19 => (24, 38),
        <= 24 => (38, 55),
        <= 29 => (55, 75),
        <= 34 => (75, 100),
        <= 39 => (100, 135),
        _ => (135, 175),
    };

    private static readonly System.Text.RegularExpressions.Regex WeaponTerm =
        new(@"([+-]?)(?:(\d*)d(\d+)|(\d+))", System.Text.RegularExpressions.RegexOptions.CultureInvariant);
}
