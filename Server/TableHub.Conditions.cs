using Microsoft.AspNetCore.SignalR;

namespace RolagemRpg;

// Condições (efeitos sem dano), com números fixos que o servidor aplica sozinho:
// - Atordoado: perde a próxima vez.
// - Cego: −5 no ataque; quem ataca ele ganha +2.
// - Amedrontado: −2 no ataque e na defesa.
// - Lento: só 1 ação por turno (perde as ações extras) e −2 na defesa.
// - Silenciado: não usa habilidades de magia nem invocação.
// - Enfraquecido: causa metade do dano.
// - Sono: perde a vez por 3 turnos; quem ataca acerta sempre e causa o dobro do dano,
//   e o golpe acorda o alvo.
public sealed partial class TableHub
{
    private static bool HasCondition(Fighter fighter, string id) => fighter.Statuses.Any(effect => effect.Id == id);

    // Ajuste no total do ataque (de quem ataca e, num alvo só, contra quem é atacado).
    private static int AttackCondition(Fighter attacker, Fighter? target)
    {
        var total = 0;
        if (HasCondition(attacker, "cego"))
        {
            total -= 5;
        }
        if (HasCondition(attacker, "amedrontado"))
        {
            total -= 2;
        }
        if (target is not null && HasCondition(target, "cego"))
        {
            total += 2;
        }
        return total;
    }

    // Ajuste no total da defesa.
    private static int DefenseCondition(Fighter defender) =>
        (HasCondition(defender, "amedrontado") ? -2 : 0) + (HasCondition(defender, "lento") ? -2 : 0);

    // Silenciado não usa magia nem invocação.
    private static bool SilencedBlocks(Fighter fighter, string kind) =>
        HasCondition(fighter, "silenciado") && kind is "magic" or "summon";

    private static void CheckSilence(Fighter? fighter, string kind)
    {
        if (fighter is not null && SilencedBlocks(fighter, kind))
        {
            throw new HubException("SILENCED");
        }
    }

    private static bool Asleep(Fighter fighter) => HasCondition(fighter, "sono");

    // Dano dobrado em quem está dormindo (antes da resistência, como o crítico).
    private static int SleepDamage(Fighter victim, int dealt) => Asleep(victim) ? dealt * 2 : dealt;

    // Ser atingido acorda.
    private static void WakeUp(Fighter victim) => victim.Statuses.RemoveAll(effect => effect.Id == "sono");

    // Enfraquecido: metade do dano (arredondado para baixo).
    private static int WeakenDamage(Fighter attacker, int raw) => HasCondition(attacker, "enfraquecido") ? raw / 2 : raw;
}
