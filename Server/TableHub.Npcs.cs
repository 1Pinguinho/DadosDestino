using Microsoft.AspNetCore.SignalR;

namespace RolagemRpg;

// NPCs aliados, inventário e combate pronto.
// - NPC: ficha do Escudo igual à do chefe, mas do lado dos jogadores (mesa ao lado das
//   deles). O mestre controla ou liga o automático; no automático, se tiver cura de vida,
//   sempre cura quem está com a vida muito baixa.
// - Inventário (chefe e NPC): poção (cura, uma por turno, sem gastar a vez), arma (ataque
//   com o dado do item) e consumível (ataque que gasta). Vira habilidade no combate.
// - Combate pronto: conjunto de modelos do Escudo que entra sozinho quando o combate começa.
public sealed partial class TableHub
{
    // Vida muito baixa: um terço da máxima ou menos.
    private const int WeakHpPercent = 33;

    // Itens usáveis do inventário viram habilidades do lutador (id "item" + id do item).
    // test: valor de cada perícia de quem usa (decide a Luta de uma arma "Força ou Agilidade").
    // all: tudo o que ele carrega (conta as peças da Yggdrasil unidas); sem isso, só os itens dados.
    private static IEnumerable<Power> ItemPowers(IEnumerable<InventoryItem> items, Func<string, int> test, IEnumerable<InventoryItem>? all = null) =>
        items.Where(item => item.Usable).Select(item => new Power
        {
            Id = "item" + item.Id,
            Name = item.Name,
            Kind = item.Category == "potion" ? "recovery" : item.DamageType,
            Notation = EquipRules.UnionNotation(item.Notation, item, all ?? items),
            Skill = AbismoRules.WeaponSkill(item.Form, item.Attribute, test),
            RecoverStat = item.RecoverStat,
            // Granada: vários alvos marcados, cada um rola Reflexos (passou = metade).
            Area = item.Area,
            StatusIds = item.StatusIds.ToList(),
            ItemId = item.Id,
            ItemConsumes = item.Consumes,
        });

    // Aliado (jogador, NPC ou summon do lado dos jogadores) de pé com a vida mais baixa,
    // se estiver com um terço da vida ou menos.
    private static Fighter? WeakestAlly(RoomState room, CombatState combat, Fighter healer)
    {
        Fighter? weakest = null;
        var lowest = double.MaxValue;
        foreach (var fighter in combat.Fighters.Where(fighter => fighter.IsBoss == healer.IsBoss && !fighter.Dead && !IsDown(room, fighter)))
        {
            var hp = HpOf(room, fighter);
            var max = fighter.LocalHp ? fighter.HpMax
                : TryAccount(room, fighter) is { } accountId ? AccountStore.Instance.Status(accountId)?.HpMax ?? 0 : 0;
            if (max <= 0 || hp <= 0 || hp * 100 > max * WeakHpPercent)
            {
                continue;
            }
            var ratio = hp / (double)max;
            if (ratio < lowest)
            {
                lowest = ratio;
                weakest = fighter;
            }
        }
        return weakest;
    }

    private static CombatPreset? MasterPreset(RoomState room, string presetId) =>
        room.Players.Values.FirstOrDefault(player => player.IsMaster)?.AccountId is { } accountId
            ? AccountStore.Instance.Presets(accountId).FirstOrDefault(preset => preset.Id == presetId)
            : null;

    // Põe no combate cada modelo do combate pronto (repetidos ganham número no nome).
    private static void AddPreset(RoomState room, CombatState combat, CombatPreset preset)
    {
        foreach (var entry in preset.Entries)
        {
            if (MasterTemplate(room, entry.TemplateId) is not { } template)
            {
                continue;
            }
            // Já tem desse modelo no combate: a contagem continua (Goblin 3, Goblin 4...).
            var existing = combat.Fighters.Count(fighter => fighter.TemplateId == template.Id);
            for (var index = 0; index < entry.Count && combat.Fighters.Count < MaxFighters; index++)
            {
                var fighter = FighterFromTemplate(template, existing + entry.Count > 1 ? $" {existing + index + 1}" : string.Empty);
                if (combat.Phase == "turns")
                {
                    fighter.Initiative = 0;
                }
                combat.Fighters.Add(fighter);
            }
        }
    }

    // Combate pronto armado na mesa (entra no próximo combate). Vazio = nenhum.
    public string GetArmedPreset()
    {
        var (code, playerId) = CurrentSeat();
        lock (RoomsLock)
        {
            var (room, _) = RequireMaster(code, playerId);
            return room.ArmedPresetId ?? string.Empty;
        }
    }

    public void ArmPreset(string presetId)
    {
        var (code, playerId) = CurrentSeat();
        lock (RoomsLock)
        {
            var (room, _) = RequireMaster(code, playerId);
            if (string.IsNullOrEmpty(presetId))
            {
                room.ArmedPresetId = null;
            }
            else
            {
                room.ArmedPresetId = MasterPreset(room, presetId)?.Id ?? throw new HubException("INVALID_REQUEST");
            }
            Persist(code, room);
        }
    }

    // Começa o combate agora com este combate pronto.
    public Task StartPresetCombat(string presetId) => MasterCombat((room, _) =>
    {
        room.ArmedPresetId = MasterPreset(room, presetId)?.Id ?? throw new HubException("INVALID_REQUEST");
        BeginCombat(room);
    });

    // Combate já começou: põe o combate pronto nele.
    public Task AddPresetToCombat(string presetId) => MasterCombat((room, combat) =>
    {
        if (combat is null)
        {
            throw new HubException("NO_COMBAT");
        }
        AddPreset(room, combat, MasterPreset(room, presetId) ?? throw new HubException("INVALID_REQUEST"));
    });
}
