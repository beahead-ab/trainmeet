// Planner 1.10.0 öppnar och sparar: Tellurian.Trains.Models.Timetables 1.1.5, som 1.10.0 byggdes
// med (ModelsVersion i Directory.Build.props), läser den gamla exporten som programmets Öppna gör
// (ImportFromJsonAsync: PlanFile.ReadAsync) och skriver den som Spara till disk gör
// (ScheduleExportService.ToJson: PlanFile.Write, indragen). Användning: Spara <gammal.json> <export.json>
using System;
using System.IO;
using Tellurian.Trains.Models.Timetables.Json;

var plan = PlanFile.Read(File.ReadAllText(args[0]));
File.WriteAllText(args[1], PlanFile.Write(plan, writeIndented: true));
Console.WriteLine($"{Path.GetFileName(args[1])}: Planner 1.10.0, schemaversion {PlanFile.CurrentSchemaVersion}, modellen {PlanFile.AppVersion}");
