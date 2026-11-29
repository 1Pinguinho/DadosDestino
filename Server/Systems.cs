namespace RolagemRpg;

// Sistema de ficha: só o Abismo (o sistema do grupo). Os outros sistemas saíram na 2.7;
// fichas de outros sistemas são descartadas ao carregar.
public sealed record SystemDef(string Id, string[] Attributes, (string Id, string Attribute)[] Skills, string[] Stats,
    string ReflexSkill, string MedicineSkill, int AttributeDefault);

public static class SheetSystems
{
    public static readonly SystemDef Abismo = new("abismo",
        new[] { "agl", "for", "int", "pre", "con" },
        Sheet.SkillList,
        new[] { "hp", "ea", "san" }, "reflexos", "medicina", 0);

    // Id simples (letras e números), para perícias e itens.
    public static string CleanId(string? text)
    {
        var id = new string((text ?? string.Empty).Where(character => char.IsAsciiLetterOrDigit(character)).ToArray());
        return id.Length > 40 ? id[..40] : id;
    }
}
