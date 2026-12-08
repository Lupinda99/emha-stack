using System.Diagnostics;

namespace Emha.Collector.Core;

// Generisches Get/Walk für die OIDs eines OID-Profils (Agent 2.9, Abgleich Nr. 16). Hält die harten Grenzen aus
// SnmpRules ein (Zeitbudget, Zeilen je Walk, Werte je Ziel) und wirft nie: ein Fehler wird zu einem Eintrag
// type "error" der betroffenen OID. Der Transport (UDP) steckt hinter ISnmpQuery, damit die Logik ohne Netz
// testbar ist (Tools/SnmpClient.cs implementiert es).
internal interface ISnmpQuery
{
    Task<List<SnmpWire.VarBind>> GetAsync(params string[] oids);
    Task<List<SnmpWire.VarBind>> GetNextAsync(string oid);
}

internal static class SnmpOidPoller
{
    public static async Task<List<SnmpRules.OidValue>> CollectAsync(ISnmpQuery q, IReadOnlyList<SnmpRules.OidRequest> requests, TimeSpan budget)
    {
        var values = new List<SnmpRules.OidValue>();
        var clock = Stopwatch.StartNew();
        bool Full() => values.Count >= SnmpRules.MaxValues;
        bool Late() => clock.Elapsed >= budget;
        var reqs = requests.Where(r => SnmpRules.OidValid(r.Oid)).Take(SnmpRules.MaxOids).ToList();

        // GET in Paketen zu 8; lehnt das Gerät ein ganzes Paket ab (v1-Art: ein unbekanntes Objekt = Fehler für
        // alle), wird einzeln nachgefragt.
        var gets = reqs.Where(r => !r.Walk).Select(r => r.Oid).ToList();
        for (var i = 0; i < gets.Count && !Full(); i += SnmpRules.GetBatch)
        {
            var batch = gets.Skip(i).Take(SnmpRules.GetBatch).ToArray();
            if (Late()) { values.AddRange(batch.Select(o => SnmpRules.Error(o, "Zeitlimit"))); continue; }
            try
            {
                AddGets(values, batch, await q.GetAsync(batch));
            }
            catch (InvalidOperationException) when (batch.Length > 1)
            {
                foreach (var o in batch)
                {
                    if (Full()) break;
                    if (Late()) { values.Add(SnmpRules.Error(o, "Zeitlimit")); continue; }
                    try { AddGets(values, new[] { o }, await q.GetAsync(o)); }
                    catch (Exception ex) { values.Add(SnmpRules.Error(o, ex.Message)); }
                }
            }
            catch (Exception ex)
            {
                values.AddRange(batch.Select(o => SnmpRules.Error(o, ex.Message)));
            }
        }

        // Walk: GETNEXT, solange die Antwort unter der OID liegt und streng weiterläuft.
        foreach (var r in reqs.Where(r => r.Walk))
        {
            var current = r.Oid;
            for (var rows = 0; rows < SnmpRules.MaxWalkRows && !Full(); rows++)
            {
                if (Late()) { values.Add(SnmpRules.Error(r.Oid, "Zeitlimit")); break; }
                List<SnmpWire.VarBind> next;
                try { next = await q.GetNextAsync(current); }
                catch (Exception ex) { values.Add(SnmpRules.Error(r.Oid, ex.Message)); break; }
                if (next.Count == 0) break;
                var vb = next[0];
                if (vb.Value is null || !SnmpRules.Under(vb.Oid, r.Oid) || !SnmpRules.OidValid(vb.Oid) || SnmpRules.CompareOid(vb.Oid, current) <= 0) break;
                values.Add(SnmpRules.ToValue(r.Oid, vb));
                current = vb.Oid;
            }
        }
        return values.Count > SnmpRules.MaxValues ? values.GetRange(0, SnmpRules.MaxValues) : values;
    }

    private static void AddGets(List<SnmpRules.OidValue> values, string[] batch, List<SnmpWire.VarBind> answer)
    {
        foreach (var o in batch)
        {
            if (values.Count >= SnmpRules.MaxValues) return;
            var vb = answer.FirstOrDefault(v => v.Oid == o);
            values.Add(vb is null ? new SnmpRules.OidValue(o, o, "none", null) : SnmpRules.ToValue(o, vb));
        }
    }
}
