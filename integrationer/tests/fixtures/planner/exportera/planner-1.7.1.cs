// Planner 1.7.1 öppnar och sparar: modellen Tellurian.Trains.Schedules.Model 4.4.1, som 1.7.1
// byggdes med, läser den gamla exporten som programmets Öppna gör (PlanFile.Read, med alla
// migreringar) och skriver den som Spara till disk gör (PlanFile.Write, indragen).
// Användning: Spara <gammal.json> <export.json>
using System;
using System.IO;
using Tellurian.Trains.Schedules.Model.PlanFiles;

var plan = PlanFile.Read(File.ReadAllText(args[0]));
File.WriteAllText(args[1], PlanFile.Write(plan, writeIndented: true));
Console.WriteLine($"{Path.GetFileName(args[1])}: Planner 1.7.1, schemaversion {PlanFile.CurrentSchemaVersion}, modellen {PlanFile.AppVersion}");
