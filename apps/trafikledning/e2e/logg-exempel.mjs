// Display fixture for img/hub/logg.jpg (#371, #527). The categories printed there
// add up to 1087. One row belongs to one category. This is not a replayable run.
export function example() {
  const top = [
    ["14:32:04", "17:42:11", "mb", "41", "clearance.reminded", { count:1, interval_seconds:180, leg_at_event:{
      train_number:"41", departure:"Västby", from_place:"vb", arrival:"Mellby", to_place:"mb", section:"s1", label:"B",
    }}],
    ["14:32:00", "17:42:10", "mb", "4411", "train.set_aside", {track:"5b"}],
    ["14:31:52", "17:42:08", "ob", "116", "clearance.answered", {approved:true}],
    ["14:30:10", "17:41:42", "ob", "6131", "train.arrived", {track:"3"}],
    ["14:29:40", "17:41:35", "ob", "8042", "train.departed"],
    ["14:29:02", "17:41:25", "Fy Syd", null, "client.approved"],
    ["14:25:03", "17:40:25", "Västby", "6123", "train.arrived", {track:"1"}],
    ["14:20:04", "17:39:11", "Västby", "41", "clearance.requested"],
    ["14:12:40", "17:37:19", "mb", null, "refused"],
    ["13:58:10", "17:33:30", null, "9801", "change.made"],
    ["08:40:00", "08:58:02", null, null, "clock.jump", {seconds:31200}],
    ["06:00:00", "08:31:40", "ob", null, "client.approved"],
    ["06:00:00", "08:30:00", null, null, "meet.started"],
  ];
  const events = [], refusals = [];
  function add([time, wall, place, train, kind, data = {}]) {
    const stamp = { model_time:time.slice(0,5), model_second:Number(time.slice(-2)), wall_time:"2026-12-12T"+wall+"+01:00", place };
    if (kind === "refused") {
      refusals.push({ ...stamp, what:"Avgång", message:"Klarering saknas.", client_id:"TMBOX-B5720A" });
    } else {
      if (train && !data.leg_at_event) data = { ...data, train_number:train };
      events.push({ ...stamp, meet_id:"test", version:2, game_day:1, train, kind, data, actor:{kind:"system"} });
    }
  }
  top.forEach(add);
  for (const [kind, count] of [["clearance.requested",409], ["train.departed",594], ["change.dropped",5],
    ["clock.stopped",13], ["client.assigned",41], ["version.switched",4], ["refused",8]]) {
    for (let i=0; i<count; i++) add(["06:00:00", "08:29:00", null, null, kind]);
  }
  events.forEach((row, i) => { row.seq = events.length - i; });
  return {events, refusals, times:top.map(row => row[0])};
}
