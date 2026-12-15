using Microsoft.AspNetCore.SignalR;

namespace RolagemRpg;

// Remédios da ficha (Livro do Mestre, seção 54: água, antídoto, cauterização, calor,
// purificação): tiram os status que o item cura. Em combate é a Ação Simples do turno e
// pode ir num aliado (targetId); fora do combate só gasta o item.
public sealed partial class TableHub
{
    public async Task UseRemedy(string itemId, string? targetId)
    {
        var (code, playerId) = CurrentSeat();
        (CombatView? Public, CombatView? Master, string? MasterConnection)? views = null;
        var changed = new List<string>();
        lock (RoomsLock)
        {
            if (!Rooms.TryGetValue(code, out var room) || !room.Players.TryGetValue(playerId, out var actor)
                || actor.ConnectionId != Context.ConnectionId)
            {
                throw new HubException("NOT_IN_ROOM");
            }
            var accountId = actor.AccountId ?? throw new HubException("NO_SHEET");
            var item = AccountStore.Instance.ReadActive(accountId, sheet => sheet.Items.FirstOrDefault(candidate => candidate.Id == itemId))
                ?? throw new HubException("NO_ITEM");
            if (item.Category != "remedy" || item.Quantity <= 0)
            {
                throw new HubException("NO_ITEM");
            }
            var combat = room.Combat;
            if (combat is { Phase: "turns", Paused: false })
            {
                var current = combat.Current;
                if (current is null || !Controls(actor, current))
                {
                    throw new HubException("NOT_YOUR_TURN");
                }
                if (current.PotionUsed)
                {
                    throw new HubException("POTION_USED");
                }
                // Alvo: o jogador escolhido no rolador (id do jogador) ou um lutador.
                var target = targetId is null ? current
                    : combat.Fighters.FirstOrDefault(fighter => fighter.PlayerId == targetId) ?? FindFighter(combat, targetId);
                if (target.IsBoss != current.IsBoss || target.Dead)
                {
                    throw new HubException("BAD_TARGET");
                }
                var snapshot = TakeSnapshot(room);
                SpendSheetItem(actor, itemId, changed);
                var cured = target.Statuses.Where(effect => item.Cures.Contains(effect.Id)).Select(effect => effect.Id).Distinct().ToList();
                target.Statuses.RemoveAll(effect => item.Cures.Contains(effect.Id));
                current.PotionUsed = true;
                combat.LastEvent = new CombatEvent("remedy", current.Id, target.Id, cured.Count) { AbilityName = item.Name, StatusIds = cured };
                CommitSnapshot(room, snapshot);
                views = CombatViews(room);
            }
            else
            {
                SpendSheetItem(actor, itemId, changed);
            }
        }
        if (views is { } combatViews)
        {
            await SendCombat(hubContext.Clients, code, combatViews);
        }
        foreach (var accountId in changed.Distinct())
        {
            await NotifyAccountChanged(hubContext, accountId);
        }
    }
}
