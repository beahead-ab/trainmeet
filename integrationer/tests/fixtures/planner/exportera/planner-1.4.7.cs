// Planner 1.4.7 sparar: modellen Tellurian.Trains.Schedules.Model 3.12.0, som 1.4.7 byggdes med,
// läser källan och skriver den med sina egna inställningar för JSON (PlanJson.CreateOptions,
// .NET:s referensbevarande form). Användning: Spara <källa.json> <export.json>
using System;
using System.IO;
using System.Text.Json;
using Tellurian.Trains.Schedules.Model.Schedules;

var plan = JsonSerializer.Deserialize<Plan>(File.ReadAllText(args[0]), PlanJson.CreateOptions())
    ?? throw new InvalidOperationException("Källan är ingen plan.");
File.WriteAllText(args[1], JsonSerializer.Serialize(plan, PlanJson.CreateOptions(writeIndented: true)));
Console.WriteLine($"{Path.GetFileName(args[1])}: Planner 1.4.7, modellen {typeof(Plan).Assembly.GetName().Version}");
