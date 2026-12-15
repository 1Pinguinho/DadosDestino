namespace RolagemRpg;

using Microsoft.AspNetCore.SignalR;

// Mãos (regra da casa): só a arma empunhada ataca. Fora do combate o jogador troca à vontade
// pela ficha; com o combate rolando, a troca passa por aqui e, nas rodadas, só na vez dele,
// gastando a Ação Simples. Enquanto ele estiver no combate, salvar a ficha não mexe nas mãos.
public sealed partial class TableHub
{
    // hand: "main", "off" ou null (guardar a arma).
    public Task Wield(string itemId, string? hand) => CombatAction((room, combat, actor) =>
    {
        if (actor.IsMaster || string.IsNullOrEmpty(actor.AccountId) || itemId is not { Length: > 0 and <= 40 }
            || (hand is not null && !EquipRules.Hands.Contains(hand)))
        {
            throw new HubException("INVALID_REQUEST");
        }
        var fighter = combat.Fighters.FirstOrDefault(candidate => candidate.PlayerId == actor.Id && !candidate.IsSummon && !candidate.MasterSide)
            ?? throw new HubException("NOT_IN_COMBAT");
        if (fighter.Dead)
        {
            throw new HubException("INVALID_REQUEST");
        }
        var rounds = combat.Phase == "turns";
        if (rounds)
        {
            if (combat.Current != fighter || combat.Paused)
            {
                throw new HubException("NOT_YOUR_TURN");
            }
            if (fighter.PotionUsed)
            {
                throw new HubException("POTION_USED");
            }
        }
        var changed = AccountStore.Instance.ChangeItems(actor.AccountId, items =>
        {
            var item = items.FirstOrDefault(candidate => candidate.Id == itemId && candidate.Category == "weapon");
            if (item is null)
            {
                return null;
            }
            var target = hand is null ? null : item.Grip == "two" ? "main" : hand;
            if (EquipRules.Wielded(item) && item.Slot == target)
            {
                return null;
            }
            PutInHand(items, item, target);
            return item;
        }) ?? throw new HubException("NO_ITEM");
        if (rounds)
        {
            fighter.PotionUsed = true;
        }
        combat.ChangedAccounts.Add(actor.AccountId);
        combat.LastEvent = new CombatEvent(hand is null ? "sheathe" : "wield", fighter.Id, null, null) { AbilityName = changed.Name };
    });

    // Põe a arma na mão (tirando o que estava nela; duas mãos tira as duas) ou guarda.
    internal static void PutInHand(List<InventoryItem> items, InventoryItem item, string? hand)
    {
        if (hand is null)
        {
            item.Equipped = false;
            item.Slot = string.Empty;
            return;
        }
        foreach (var other in items.Where(other => other != item && EquipRules.Wielded(other)
            && (other.Slot == hand || item.Grip == "two" || (other.Grip == "two" && hand == "off"))))
        {
            other.Equipped = false;
            other.Slot = string.Empty;
        }
        item.Equipped = true;
        item.Slot = hand;
        EquipRules.EnforceHands(items);
    }

    // A conta está lutando num combate agora (salvar a ficha não troca as armas).
    public static bool InCombat(string accountId)
    {
        lock (RoomsLock)
        {
            return Rooms.Values.Any(room => room.Combat is { } combat && combat.Fighters.Any(fighter => !fighter.MasterSide && !fighter.IsSummon
                && room.Players.TryGetValue(fighter.PlayerId ?? string.Empty, out var player) && player.AccountId == accountId));
        }
    }
}
