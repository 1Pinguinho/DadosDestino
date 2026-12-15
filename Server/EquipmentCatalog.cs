// Gerado por catalogos/equipamentos.py: não edite à mão.
namespace RolagemRpg;

public static class EquipmentCatalog
{
    public sealed record Family(string Weight, bool Quiet, TraitFx[] Set3, TraitFx[] Set5);

    public static readonly Dictionary<string, Family> Families = new()
    {
        ["tecido"] = new("light", false, new TraitFx[] { new("skill", "magia", 1) }, new TraitFx[] { new("skill", "arcano", 1), new("max", "ea", 5) }),
        ["couro"] = new("light", false, new TraitFx[] { new("skill", "furtividade", 1) }, new TraitFx[] { new("skill", "reflexos", 1) }),
        ["seda"] = new("light", false, new TraitFx[] { new("skill", "furtividade", 1) }, new TraitFx[] { new("skill", "enganacao", 1), new("skill", "furtividade", 1) }),
        ["peles"] = new("medium", false, new TraitFx[] { new("skill", "sobrevivencia", 1) }, new TraitFx[] { new("skill", "intimidacao", 1), new("skill", "fortitude", 1) }),
        ["batido"] = new("medium", false, new TraitFx[] { new("skill", "atletismo", 1) }, new TraitFx[] { new("skill", "fortitude", 1) }),
        ["malha"] = new("medium", false, new TraitFx[] { new("skill", "fortitude", 1) }, new TraitFx[] { new("resist", "physical", 2) }),
        ["escamas"] = new("medium", false, new TraitFx[] { new("skill", "vontade", 1) }, new TraitFx[] { new("resist", "magic", 2) }),
        ["runica"] = new("medium", false, new TraitFx[] { new("skill", "arcano", 1) }, new TraitFx[] { new("skill", "magia", 1), new("skill", "vontade", 1) }),
        ["balistica"] = new("medium", false, new TraitFx[] { new("skill", "pontaria", 1) }, new TraitFx[] { new("resist", "pierce", 3) }),
        ["placas"] = new("heavy", false, new TraitFx[] { new("skill", "intimidacao", 1) }, new TraitFx[] { new("resist", "physical", 3) }),
        ["metal"] = new("heavy", true, new TraitFx[] { new("skill", "fortitude", 1) }, new TraitFx[] { new("resist", "physical", 2), new("resist", "magic", 2), new("resist", "pierce", 2) }),
        ["abissal"] = new("heavy", false, new TraitFx[] { new("skill", "vontade", 1), new("skill", "fortitude", 1) }, new TraitFx[] { new("max", "hp", 5), new("resist", "physical", 3), new("resist", "magic", 3), new("resist", "pierce", 3) }),
    };
}
