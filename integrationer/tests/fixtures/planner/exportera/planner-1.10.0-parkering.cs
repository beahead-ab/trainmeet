// Planner 1.10.0 markerar ett spår som parkeringsspår och sparar: kryssrutan Uppställningsspår? på
// fliken Driftplatser (OperationLocationsTab.SetTrackParking: EnsurePlanningOf(spåret).IsParking =
// true) i Tellurian.Trains.Models.Timetables 1.1.5, som 1.10.0 byggdes med, och sedan Spara till
// disk (ScheduleExportService.ToJson: PlanFile.Write, indragen). Inget annat i planen ändras.
// Användning: Parkera <plan.json> <export.json> <driftplatsens signatur> <spårets beteckning>
using System;
using System.IO;
using System.Linq;
using Tellurian.Trains.Models.Timetables;
using Tellurian.Trains.Models.Timetables.Json;

var plan = PlanFile.Read(File.ReadAllText(args[0]));
var location = plan.Timetable.Layout.OperationLocations.Single(l => l.Signature == args[2]);
var track = location.Tracks.Single(t => t.Designation == args[3]);
plan.Timetable.EnsurePlanningOf(track).IsParking = true;
File.WriteAllText(args[1], PlanFile.Write(plan, writeIndented: true));
Console.WriteLine($"{Path.GetFileName(args[1])}: Planner 1.10.0, {location.Signature} spår {track.Designation} (id {track.Id}) är parkeringsspår");
