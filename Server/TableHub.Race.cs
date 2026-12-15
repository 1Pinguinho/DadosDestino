namespace RolagemRpg;

using Microsoft.AspNetCore.SignalR;

// Passivas da raça no combate: "uma vez por combate / cena / descanso longo / sessão".
// O jogador usa a qualquer hora do combate (não gasta ação). O servidor confere o nível,
// guarda o uso (no combate, ou na ficha para descanso e sessão) e, quando o livro diz
// "+X em Perícia por N turnos", dá esse bônus como buff.
public sealed partial class TableHub
{
    public Task UseRacePassive(int index) => CombatAction((room, combat, actor) =>
    {
        if (actor.IsMaster || string.IsNullOrEmpty(actor.AccountId))
        {
            throw new HubException("INVALID_REQUEST");
        }
        var fighter = combat.Fighters.FirstOrDefault(candidate => candidate.PlayerId == actor.Id && !candidate.IsSummon && !candidate.MasterSide)
            ?? throw new HubException("NOT_IN_COMBAT");
        if (fighter.Dead)
        {
            throw new HubException("INVALID_REQUEST");
        }
        // Lê a ficha ativa: raça, nível e o que já gastou fora deste combate.
        var info = AccountStore.Instance.ReadActive(actor.AccountId, sheet =>
        {
            var list = RacePassives.ByRace.GetValueOrDefault(sheet.RaceId);
            return list is null || index < 0 || index >= list.Length || list[index].Level > sheet.Level || list[index].Use.Length == 0
                ? null
                : new { Entry = list[index], Used = sheet.RaceUses.Contains($"{list[index].Use}:{index}") };
        }) ?? throw new HubException("INVALID_REQUEST");
        var entry = info.Entry;
        var lasting = entry.Use is "rest" or "session";
        if (fighter.RaceUsed.Contains(index) || (lasting && info.Used))
        {
            throw new HubException("ALREADY_USED");
        }
        fighter.RaceUsed.Add(index);
        if (lasting)
        {
            AccountStore.Instance.ChangeActive<object>(actor.AccountId, sheet =>
            {
                sheet.RaceUses.Add($"{entry.Use}:{index}");
                return true;
            });
            combat.ChangedAccounts.Add(actor.AccountId);
        }
        // Bônus por turnos (um buff por perícia), como um buff de ficha.
        foreach (var fx in entry.BuffFx.Where(fx => fx.T == "skill"))
        {
            var id = $"race:{index}:{fx.K}";
            fighter.Buffs.RemoveAll(buff => buff.PowerId == id);
            fighter.Buffs.Add(new ActiveBuff
            {
                PowerId = id,
                Name = entry.Name,
                Skill = fx.K,
                Bonus = fx.V,
                TurnsLeft = Math.Max(1, entry.BuffTurns),
                Fresh = fighter == combat.Current,
            });
        }
        combat.LastEvent = new CombatEvent("racePassive", fighter.Id, null, entry.BuffFx.Length > 0 ? entry.BuffTurns : null) { AbilityName = entry.Name };
    });
}
