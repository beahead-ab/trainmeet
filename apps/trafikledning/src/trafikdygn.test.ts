import { describe, expect, it } from "vitest";
import { runningAt, trafficWeek } from "./trafikdygn";
import type { Package } from "./api";

const example = {
  meet: {traffic_week: {days: 3, start_weekday: "mon"}},
  places: [{id:"a"},{id:"b"},{id:"c"}],
  trains: [
    {number:"41",days:["fri"],calls:[{place:"a",departure:"23:50"},{place:"b",arrival:"00:10",departure:"01:00",day_offset:1},{place:"c",arrival:"01:30",day_offset:1}]},
    {number:"116",days:["sat"],calls:[{place:"a",departure:"00:02"},{place:"b",arrival:"00:04",departure:"00:05"},{place:"c",arrival:"00:09"}]},
  ]
} as unknown as Package;

describe("Trafikdygn i Nu", () => {
  it("uses the chosen weekday, counts moving trains once per bar and cuts off at arrival", () => {
    const week = trafficWeek(example,"sat",2);
    expect(week.map(day => day.day)).toEqual(["fri","sat","sun"]);
    expect(week[0]!.counts[47]).toBe(1);
    expect(week[1]!.counts.slice(0,4)).toEqual([2,0,1,0]);
    expect(runningAt(week[1]!,3)).toEqual(["41","116"]);
    expect(runningAt(week[1]!,4)).toEqual(["41"]);
    expect(runningAt(week[1]!,10)).toEqual([]);
    expect(runningAt(week[1]!,60)).toEqual(["41"]);
    expect(week[2]!.counts.every(n => n === 0)).toBe(true);
  });

  it("shows all game days across weeks and always includes the current one", () => {
    const longer = {...example,meet:{...example.meet,traffic_week:{days:12,start_weekday:"mon"}}} as Package;
    const week = trafficWeek(longer,"mon",11);
    expect(week).toHaveLength(12);
    expect(week[10]!.day).toBe("mon");
    expect(week[8]!.counts).toEqual(week[1]!.counts);
    expect(trafficWeek(example,"sat",5).at(-1)?.index).toBe(5);
    expect(trafficWeek(example,"sat",34).at(-1)?.index).toBe(34);
  });
});
