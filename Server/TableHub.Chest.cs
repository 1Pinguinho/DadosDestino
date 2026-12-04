using Microsoft.AspNetCore.SignalR;

namespace RolagemRpg;

// Baú de loot da mesa. Quando um chefe ou inimigo cai, o que sobrou no inventário dele vai
// para o baú (NPCs aliados e summons não deixam nada). O mestre também põe itens à mão,
// dá um item a um jogador ou libera o baú para os jogadores pegarem sozinhos, escolhendo
// quantos. Tudo acontece com a sala travada: dois jogadores pegando ao mesmo tempo nunca
// levam mais do que o baú tem (o segundo recebe "acabou" ou só o que sobrou).
public sealed partial class TableHub
{
    private const int MaxChestItems = 60;

    private sealed class ChestItem
    {
        public string Id { get; init; } = Guid.NewGuid().ToString("N");
        public InventoryItem Item { get; init; } = new();
        public string From { get; init; } = string.Empty;
        // Inimigo de onde caiu (o Desfazer tira o loot de quem voltou à vida).
        public string? SourceFighterId { get; init; }
    }

    private static ChestView ChestOf(RoomState room) => new(room.ChestOpen,
        room.Chest.Select(entry => new ChestItemView(entry.Id, entry.Item.Name, entry.Item.Category, entry.Item.Notation, entry.Item.Quantity,
            entry.Item.RecoverStat, entry.Item.DamageType, entry.From)).ToArray());

    // Inimigo caiu: o que sobrou do inventário dele vai para o baú.
    private static void DropLoot(RoomState room, Fighter fighter)
    {
        if (!fighter.IsBoss || fighter.IsSummon || fighter.LootDropped)
        {
            return;
        }
        fighter.LootDropped = true;
        foreach (var item in fighter.Inventory)
        {
            var left = item.Category == "other" ? item.Quantity : fighter.ItemsLeft(item.Id);
            if (left <= 0 || room.Chest.Count >= MaxChestItems)
            {
                continue;
            }
            var copy = item.Normalized();
            copy.Quantity = left;
            room.Chest.Add(new ChestItem { Item = copy, From = fighter.Name, SourceFighterId = fighter.Id });
        }
        room.ChestDirty = true;
    }

    // Desfazer: quem voltou de pé (e ainda não deixou loot) leva de volta o que deixou.
    private static void ReturnUndoneLoot(RoomState room, CombatState combat)
    {
        var back = combat.Fighters.Where(fighter => fighter.IsBoss && !fighter.LootDropped).Select(fighter => fighter.Id).ToHashSet(StringComparer.Ordinal);
        if (room.Chest.RemoveAll(entry => entry.SourceFighterId is { } id && back.Contains(id)) > 0)
        {
            room.ChestDirty = true;
        }
    }

    // Põe o item na ficha ativa (junta com um igual que já exista). Devolve quantos entraram.
    private static int GiveToSheet(PlayerState player, InventoryItem item, int quantity)
    {
        var accountId = player.AccountId ?? throw new HubException("NO_SHEET");
        var added = AccountStore.Instance.ChangeItems(accountId, items =>
        {
            var same = items.FirstOrDefault(candidate => candidate.Name == item.Name && candidate.Category == item.Category
                && candidate.Notation == item.Notation && candidate.RecoverStat == item.RecoverStat && candidate.DamageType == item.DamageType);
            if (same is not null)
            {
                var room = Math.Min(quantity, 99 - same.Quantity);
                if (room <= 0)
                {
                    return null;
                }
                same.Quantity += room;
                return (object)room;
            }
            if (items.Count >= InventoryItem.MaxSheetItems)
            {
                return null;
            }
            var copy = item.Normalized();
            var fresh = new InventoryItem
            {
                Id = Guid.NewGuid().ToString("N"), Name = copy.Name, Category = copy.Category, Notation = copy.Notation,
                Quantity = Math.Min(99, quantity), RecoverStat = copy.RecoverStat, DamageType = copy.DamageType,
            };
            items.Add(fresh);
            return (object)fresh.Quantity;
        });
        return added is int count ? count : throw new HubException("INVENTORY_FULL");
    }

    // Tira do baú e põe na ficha (com a sala travada).
    private static int MoveFromChest(RoomState room, PlayerState player, string chestItemId, int quantity)
    {
        var entry = room.Chest.FirstOrDefault(candidate => candidate.Id == chestItemId) ?? throw new HubException("CHEST_GONE");
        if (entry.Item.Quantity <= 0)
        {
            throw new HubException("CHEST_GONE");
        }
        var wanted = Math.Clamp(quantity, 1, entry.Item.Quantity);
        var given = GiveToSheet(player, entry.Item, wanted);
        entry.Item.Quantity -= given;
        if (entry.Item.Quantity <= 0)
        {
            room.Chest.Remove(entry);
        }
        room.ChestDirty = true;
        return given;
    }

    public ChestView GetChest()
    {
        var (code, playerId) = CurrentSeat();
        lock (RoomsLock)
        {
            if (!Rooms.TryGetValue(code, out var room) || !room.Players.ContainsKey(playerId))
            {
                throw new HubException("NOT_IN_ROOM");
            }
            return ChestOf(room);
        }
    }

    // Mestre: libera (ou fecha) o baú para os jogadores pegarem sozinhos.
    public Task SetChestOpen(bool open) => ChestChange((room, actor) =>
    {
        RequireMasterActor(actor);
        room.ChestOpen = open;
        return null;
    });

    // Mestre: põe um item no baú.
    public Task AddChestItem(InventoryItem item) => ChestChange((room, actor) =>
    {
        RequireMasterActor(actor);
        var clean = (item ?? throw new HubException("INVALID_REQUEST")).Normalized();
        if (clean.Name.Length == 0 || clean.Quantity <= 0 || room.Chest.Count >= MaxChestItems)
        {
            throw new HubException("INVALID_REQUEST");
        }
        room.Chest.Add(new ChestItem { Item = clean, From = actor.Name });
        return null;
    });

    public Task RemoveChestItem(string chestItemId) => ChestChange((room, actor) =>
    {
        RequireMasterActor(actor);
        room.Chest.RemoveAll(entry => entry.Id == chestItemId);
        return null;
    });

    // Mestre: dá um item (e quantos) a um jogador.
    public Task GiveChestItem(string chestItemId, string playerId, int quantity) => ChestChange((room, actor) =>
    {
        RequireMasterActor(actor);
        if (!room.Players.TryGetValue(playerId ?? string.Empty, out var player) || player.IsSpectator || player.IsMaster)
        {
            throw new HubException("TARGET_UNAVAILABLE");
        }
        var name = room.Chest.FirstOrDefault(entry => entry.Id == chestItemId)?.Item.Name ?? string.Empty;
        var given = MoveFromChest(room, player, chestItemId, quantity);
        return new ItemReceived(player.Id, name, given, actor.Name);
    });

    // Jogador: pega do baú liberado (escolhendo quantos).
    public Task TakeChestItem(string chestItemId, int quantity) => ChestChange((room, actor) =>
    {
        if (actor.IsSpectator || (!room.ChestOpen && !actor.IsMaster))
        {
            throw new HubException("CHEST_CLOSED");
        }
        var name = room.Chest.FirstOrDefault(entry => entry.Id == chestItemId)?.Item.Name ?? string.Empty;
        var given = MoveFromChest(room, actor, chestItemId, quantity);
        return new ItemReceived(actor.Id, name, given, null);
    });

    private static void RequireMasterActor(PlayerState actor)
    {
        if (!actor.IsMaster)
        {
            throw new HubException("MASTER_ONLY");
        }
    }

    private async Task ChestChange(Func<RoomState, PlayerState, ItemReceived?> change)
    {
        var (code, playerId) = CurrentSeat();
        ChestView chest;
        ItemReceived? received;
        string? accountId = null;
        lock (RoomsLock)
        {
            if (!Rooms.TryGetValue(code, out var room) || !room.Players.TryGetValue(playerId, out var actor)
                || actor.ConnectionId != Context.ConnectionId)
            {
                throw new HubException("NOT_IN_ROOM");
            }
            received = change(room, actor);
            room.ChestDirty = false;
            chest = ChestOf(room);
            if (received is not null && room.Players.TryGetValue(received.PlayerId, out var player))
            {
                accountId = player.AccountId;
            }
            Persist(code, room);
        }
        await Clients.Group(code).SendAsync("ChestUpdated", chest);
        if (received is not null)
        {
            await Clients.Group(code).SendAsync("ItemReceived", received);
        }
        if (accountId is not null)
        {
            await NotifyAccountChanged(hubContext, accountId);
        }
    }
}

public sealed record ChestItemView(string Id, string Name, string Category, string Notation, int Quantity, string RecoverStat, string DamageType, string From);
public sealed record ChestView(bool Open, IReadOnlyList<ChestItemView> Items);
public sealed record ItemReceived(string PlayerId, string Name, int Quantity, string? By);
