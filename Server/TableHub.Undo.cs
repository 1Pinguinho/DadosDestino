using Microsoft.AspNetCore.SignalR;

namespace RolagemRpg;

// Desfazer (só o mestre): antes de cada ação do combate o servidor guarda uma cópia do
// combate inteiro e da vida e da EA das fichas dos jogadores. Só fica guardada a ação que
// mudou alguma coisa (entrou no registro). Ao desfazer, tudo volta e o combate pausa,
// para nenhum chefe no automático repetir a ação na hora. Guarda as últimas 10.
public sealed partial class TableHub
{
    private const int MaxUndo = 10;

    private sealed class UndoSnapshot
    {
        public CombatState Combat { get; init; } = null!;
        public Dictionary<string, (int Hp, int Ea)> Accounts { get; init; } = new(StringComparer.Ordinal);
        // Itens das fichas (para devolver poção ou consumível gasto na ação desfeita).
        public Dictionary<string, List<InventoryItem>> Items { get; init; } = new(StringComparer.Ordinal);
        public int LogCount { get; init; }
        public LogEntry? LastLog { get; init; }
        // O que a ação fez (para o botão dizer o que vai ser desfeito).
        public CombatEvent? Event { get; set; }
    }

    // Antes de uma ação: cópia do combate e das fichas de quem está nele.
    private static UndoSnapshot? TakeSnapshot(RoomState room)
    {
        if (room.Combat is not { } combat)
        {
            return null;
        }
        var accounts = new Dictionary<string, (int Hp, int Ea)>(StringComparer.Ordinal);
        var items = new Dictionary<string, List<InventoryItem>>(StringComparer.Ordinal);
        foreach (var fighter in combat.Fighters)
        {
            if (TryAccount(room, fighter) is { } accountId && AccountStore.Instance.Status(accountId) is { } status)
            {
                accounts[accountId] = (status.Hp, status.Ea);
                items[accountId] = AccountStore.Instance.ReadActive(accountId, sheet => sheet.Items.Select(item => item.Normalized()).ToList()) ?? new();
            }
        }
        return new UndoSnapshot { Combat = combat.Clone(), Accounts = accounts, Items = items, LogCount = combat.Log.Count, LastLog = combat.Log.LastOrDefault() };
    }

    // Depois da ação: guarda a cópia se a ação mudou o registro do combate.
    private static void CommitSnapshot(RoomState room, UndoSnapshot? snapshot)
    {
        if (snapshot is null || room.Combat is not { } combat)
        {
            return;
        }
        if (combat.Log.Count == snapshot.LogCount && ReferenceEquals(combat.Log.LastOrDefault(), snapshot.LastLog))
        {
            return;
        }
        // Pausar e continuar não entram (não mudam o jogo).
        if (combat.LastEvent?.Type is "paused" or "resumed")
        {
            return;
        }
        snapshot.Event = combat.LastEvent;
        room.Undo.Add(snapshot);
        if (room.Undo.Count > MaxUndo)
        {
            room.Undo.RemoveAt(0);
        }
    }

    public async Task UndoCombat()
    {
        var (code, playerId) = CurrentSeat();
        (CombatView? Public, CombatView? Master, string? MasterConnection) views;
        string[] changed;
        lock (RoomsLock)
        {
            var (room, _) = RequireMaster(code, playerId);
            if (room.Combat is null || room.Undo.Count == 0)
            {
                throw new HubException("NOTHING_TO_UNDO");
            }
            var snapshot = room.Undo[^1];
            room.Undo.RemoveAt(room.Undo.Count - 1);
            var combat = snapshot.Combat;
            // Pausado: o mestre decide quando continuar (o tempo recomeça cheio).
            combat.Paused = true;
            combat.PausedRemaining = combat.TurnSeconds > 0 ? TimeSpan.FromSeconds(combat.TurnSeconds) : CombatState.Never - DateTime.UtcNow;
            combat.AutoEndUtc = null;
            combat.LastTicks.Clear();
            room.Combat = combat;
            ReturnUndoneLoot(room, combat);
            foreach (var (accountId, (hp, ea)) in snapshot.Accounts)
            {
                AccountStore.Instance.ChangeStatus(accountId, null, "hp", (_, _) => hp);
                AccountStore.Instance.ChangeStatus(accountId, null, "ea", (_, _) => ea);
                if (snapshot.Items.TryGetValue(accountId, out var before))
                {
                    RestoreSpentItems(accountId, before);
                }
                combat.ChangedAccounts.Add(accountId);
            }
            combat.LastEvent = new CombatEvent("undo", null, null, null) { Undone = snapshot.Event };
            room.LastActivityUtc = DateTime.UtcNow;
            views = CombatViews(room);
            changed = combat.ChangedAccounts.ToArray();
            combat.ChangedAccounts.Clear();
        }
        await SendCombat(hubContext.Clients, code, views);
        foreach (var accountId in changed)
        {
            await NotifyAccountChanged(hubContext, accountId);
        }
    }
    // Devolve o que a ação desfeita gastou (sem tirar o que entrou depois, como um loot).
    private static void RestoreSpentItems(string accountId, List<InventoryItem> before)
    {
        AccountStore.Instance.ChangeItems(accountId, items =>
        {
            var changed = false;
            foreach (var old in before)
            {
                var current = items.FirstOrDefault(item => item.Id == old.Id);
                if (current is null)
                {
                    items.Add(old.Normalized());
                    changed = true;
                }
                else if (current.Quantity < old.Quantity)
                {
                    current.Quantity = old.Quantity;
                    changed = true;
                }
            }
            return changed ? (object)true : null;
        });
    }
}
