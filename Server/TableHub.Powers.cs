using Microsoft.AspNetCore.SignalR;

namespace RolagemRpg;

// Habilidades da ficha (ataques, magias e curas). O servidor confere tudo: a habilidade
// tem que estar na ficha ativa de quem usa, ter EA suficiente e, em combate, estar
// dentro dos usos por turno e fora da recarga. A EA sai na hora de usar.
public sealed partial class TableHub
{
    private static int? NaturalD20(RollPayload roll) =>
        roll.Dice?.FirstOrDefault(die => die.Sides == 20 && die.Used) is { } die ? (int)die.Natural : null;

    private const string DualId = "dual";
    private sealed record PowerLookup(Power? Power, bool NotWielded);

    private static Power FindPower(PlayerState actor, string powerId)
    {
        if (actor.AccountId is not { } accountId)
        {
            throw new HubException("NO_SHEET");
        }
        // Item da ficha (arma ou consumível no ataque): vira habilidade como os do chefe.
        // Arma só ataca empunhada; "dual" = as duas armas leves das mãos num ataque só.
        if (powerId == DualId || powerId.StartsWith("item", StringComparison.Ordinal))
        {
            var found = AccountStore.Instance.ReadActive(accountId, sheet => new PowerLookup(SheetPower(sheet, powerId),
                powerId != DualId && sheet.Items.FirstOrDefault(item => "item" + item.Id == powerId) is { Category: "weapon", Usable: true } weapon && !EquipRules.Wielded(weapon)));
            return found?.Power ?? throw new HubException(found?.NotWielded == true ? "NOT_WIELDED" : powerId == DualId ? "NO_DUAL" : "NO_ITEM");
        }
        return AccountStore.Instance.ReadActive(accountId, sheet => sheet.Powers.FirstOrDefault(power => power.Id == powerId))
            ?? throw new HubException("NO_ABILITY");
    }

    // Gasta um item da ficha do jogador (poção e consumível). Sem o item, erro.
    private static void SpendSheetItem(PlayerState actor, string itemId, List<string> changedAccounts)
    {
        var accountId = actor.AccountId ?? throw new HubException("NO_SHEET");
        var spent = AccountStore.Instance.ChangeItems(accountId, items =>
        {
            var item = items.FirstOrDefault(candidate => candidate.Id == itemId);
            if (item is null || item.Quantity <= 0)
            {
                return null;
            }
            if (item.Consumes)
            {
                item.Quantity--;
            }
            return item;
        });
        if (spent is null)
        {
            throw new HubException("NO_ITEM");
        }
        changedAccounts.Add(accountId);
    }

    // Começo do turno de alguém: zera os usos e conta um turno de recarga.
    private static void StartPowerTurn(Fighter fighter)
    {
        fighter.PowerUses.Clear();
        foreach (var id in fighter.PowerCooldowns.Keys.ToArray())
        {
            if (--fighter.PowerCooldowns[id] <= 0)
            {
                fighter.PowerCooldowns.Remove(id);
            }
        }
    }

    // Confere e gasta: EA, usos neste turno e recarga. Devolve a habilidade.
    // extraEa: EA adicional do escalonamento (só jogadores), de ScaleEvery em ScaleEvery até o limite.
    private static Power UsePower(RoomState room, CombatState? combat, Fighter? fighter, PlayerState? actor, string powerId, List<string> changedAccounts,
        int extraEa = 0)
    {
        var power = fighter is { MasterSide: true }
            ? fighter.Powers.FirstOrDefault(candidate => candidate.Id == powerId) ?? throw new HubException("NO_ABILITY")
            : FindPower(actor ?? throw new HubException("NO_SHEET"), powerId);
        if (fighter is { MasterSide: true } && power.MaxUses > 0 && fighter.PowerTotalUses.GetValueOrDefault(power.Id) >= power.MaxUses)
        {
            throw new HubException("ABILITY_USED");
        }
        CheckSilence(fighter, power.Kind);
        if (extraEa != 0 && (fighter is { MasterSide: true } || !AbismoRules.ExtraEaAllowed(power, extraEa)))
        {
            throw new HubException("INVALID_EXTRA_EA");
        }
        // Monta o dano escalonado antes de gastar qualquer coisa (falha sem cobrar).
        var used = power.WithExtraEa(extraEa);
        var cost = power.EaCost + extraEa;
        // Item do inventário: precisa ter sobrado (poção e consumível gastam um).
        if (fighter is { MasterSide: true } && power.ItemId is { } itemId)
        {
            if (fighter.ItemsLeft(itemId) <= 0)
            {
                throw new HubException("NO_ITEM");
            }
            if (power.ItemConsumes)
            {
                fighter.ItemsUsed[itemId] = fighter.ItemsUsed.GetValueOrDefault(itemId) + 1;
            }
        }
        if (fighter is not null)
        {
            if (fighter.PowerCooldowns.TryGetValue(power.Id, out var left) && left > 0)
            {
                throw new HubException("ABILITY_COOLDOWN");
            }
            if (power.UsesPerTurn > 0 && fighter.PowerUses.GetValueOrDefault(power.Id) >= power.UsesPerTurn)
            {
                throw new HubException("ABILITY_USED");
            }
        }
        if (cost > 0 && fighter is { MasterSide: true })
        {
            // Chefe: a EA é dele, no combate.
            if (cost > fighter.Ea)
            {
                throw new HubException("NOT_ENOUGH_MANA");
            }
            fighter.Ea -= cost;
        }
        else if (cost > 0)
        {
            var status = AccountStore.Instance.Status(actor!.AccountId!) ?? throw new HubException("NO_SHEET");
            if (cost > status.Ea)
            {
                throw new HubException("NOT_ENOUGH_MANA");
            }
            AccountStore.Instance.ChangeStatus(actor!.AccountId!, null, "ea", (current, _) => current - cost);
            changedAccounts.Add(actor!.AccountId!);
        }
        if (fighter is not null)
        {
            fighter.PowerUses[power.Id] = fighter.PowerUses.GetValueOrDefault(power.Id) + 1;
            fighter.PowerTotalUses[power.Id] = fighter.PowerTotalUses.GetValueOrDefault(power.Id) + 1;
            if (power.Cooldown > 0)
            {
                // +1 porque o próximo começo de turno já desconta um.
                fighter.PowerCooldowns[power.Id] = power.Cooldown + 1;
            }
        }
        // Item da ficha do jogador (consumível): gasta um.
        if (power.ItemId is { } sheetItemId && fighter is not { MasterSide: true } && actor is not null)
        {
            SpendSheetItem(actor, sheetItemId, changedAccounts);
        }
        return used;
    }

    // Rolagem de habilidade fora do ataque: curas (em combate, gastam a vez) e qualquer
    // habilidade fora de combate (só gasta a EA). Devolve quanto curou (ou null).
    private static (int? Applied, string? EffectTargetId, string Label, string? RecoverStat) ApplyPowerRoll(
        RoomState room, PlayerState actor, RollPayload roll, List<string> changedAccounts)
    {
        if (roll.AbilityId is null)
        {
            throw new HubException("INVALID_ROLL");
        }
        var combat = room.Combat;
        var inTurns = combat is { Phase: "turns", Paused: false } && combat.Fighters.Any(candidate => candidate.PlayerId == actor.Id);
        Fighter? fighter = null;
        var preview = FindPower(actor, roll.AbilityId);
        if (inTurns)
        {
            if (preview.IsAttack)
            {
                // Ataques em combate passam pelo teste contra o alvo (rolagem de ataque).
                throw new HubException("ABILITY_NEEDS_TARGET");
            }
            fighter = RequireTurn(combat!, actor, "act");
        }
        var power = UsePower(room, combat, fighter, actor, roll.AbilityId, changedAccounts, roll.ExtraEa);
        if (power.IsAttack)
        {
            return (null, null, power.Name, null);
        }
        if (power.IsSummon)
        {
            // Invocação: em combate cria os summons e gasta a vez; fora dele, só a rolagem.
            if (fighter is not null)
            {
                SpawnSummons(room, combat!, fighter, power);
                EndAction(combat!, room);
            }
            return (null, null, power.Name, null);
        }

        // Cura: você, um aliado ou todos os jogadores (área). Nunca um chefe.
        var amount = (int)Math.Max(0, Math.Min(Sheet.MaxStatus, Math.Floor(roll.Total)));
        var targets = power.Area == "area"
            ? room.Players.Values.Where(player => !player.IsSpectator && !player.IsMaster && player.AccountId is not null && AccountStore.Instance.Status(player.AccountId) is not null).ToList()
            : new List<PlayerState>
            {
                roll.EffectTargetId is null ? actor
                    : room.Players.TryGetValue(roll.EffectTargetId, out var found) && !found.IsSpectator ? found
                    : throw new HubException("TARGET_UNAVAILABLE"),
            };
        var total = 0;
        foreach (var player in targets)
        {
            if (player.AccountId is null || AccountStore.Instance.Status(player.AccountId) is null)
            {
                if (power.Area == "area")
                {
                    continue;
                }
                throw new HubException("NO_SHEET");
            }
            int before = 0, after = 0;
            AccountStore.Instance.ChangeStatus(player.AccountId, null, power.RecoverStat, (current, max) =>
            {
                before = current;
                // Caído: a cura sobe a vida só até 0 (diminui a DT, mas não levanta).
                var ceiling = power.RecoverStat == "hp" && current <= 0 ? 0 : max;
                after = Math.Max(current, Math.Min(ceiling, current + amount));
                return after;
            });
            total += after - before;
            changedAccounts.Add(player.AccountId);
        }
        if (fighter is not null)
        {
            combat!.LastEvent = new CombatEvent("power", fighter.Id, null, total) { AbilityName = power.Name };
            EndAction(combat, room);
        }
        return (total, power.Area == "area" ? null : targets[0].Id, power.Name, power.RecoverStat);
    }
}
