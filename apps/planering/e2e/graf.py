"""Synthetic plan for graf.mjs. Use Planering's own check for both the times and the refs."""

import json

from contracts.meet import MeetPackage
from contracts.planning import Check, Draft
from planering.check import check

names = {
    "FyN": "Fy Norr",
    "Vby": "Västby industriområde",
    "Eku": "Ekudden",
    "Mly": "Mellby",
    "Trp": "Hammarbyterminalen",
    "Oby": "Östby",
    "FyS": "Fy Syd",
    "Sjo": "Sjöhagen",
}
paths = [
    ["FyN", "Vby"],
    ["Vby", "Eku", "Mly"],
    ["Mly", "Trp", "Oby"],
    ["Oby", "FyS"],
    ["Mly", "Sjo"],
]


def train(number: str, day: str, path: list[str], times: list[int]) -> dict[str, object]:
    calls = []
    for i, (place, at) in enumerate(zip(path, times, strict=True)):
        time = f"{at // 60:02}:{at % 60:02}"
        calls.append(
            {
                "id": f"t{number}-{i}",
                "place": place,
                "departure": time if i + 1 < len(path) else None,
                "arrival": time if i else None,
            }
        )
    return {
        "id": f"t{number}",
        "number": number,
        "days": [day],
        "calls": calls,
        "train_type": "G" if number == "8042" else "P",
    }


trains = [
    train(
        "6123",
        "sat",
        ["FyN", "Vby", "Eku", "Mly", "Trp", "Oby", "FyS"],
        [877, 890, 895, 900, 905, 910, 920],
    ),
    train(
        "8042",
        "sat",
        ["FyS", "Oby", "Trp", "Mly", "Eku", "Vby", "FyN"],
        [872, 882, 887, 892, 897, 902, 912],
    ),
    train("41", "sat", paths[0], [878, 888]),
    train("410", "fri", paths[1], [880, 885, 890]),
    train("411", "fri", paths[1], [883, 888, 893]),
]
# 64 trains on Saturday, including two departures one minute apart at Fy Norr.
for i in range(61):
    start = i * 21
    if 830 <= start <= 940:
        continue
    trains.append(
        train(
            str(5000 + i),
            "sat",
            ["FyN", "Vby", "Eku", "Mly"],
            [start, start + 7, start + 10, start + 14],
        )
    )
while len(trains) < 66:
    start = 1320 + (66 - len(trains)) * 14
    trains.append(train(str(7000 + len(trains)), "sat", paths[3], [start, start + 6]))

main = list(names)[:-1]
package = MeetPackage.model_validate(
    {
        "meet": {
            "id": "grimslov",
            "name": "Grimslöv 2027",
            "traffic_week": {"start_weekday": "fri", "days": 3},
        },
        "clock": {"start_time": "14:00"},
        "places": [
            {
                "id": code,
                "code": code,
                "name": name,
                "kind": "halt" if code in ("Eku", "Trp") else "manned",
            }
            for code, name in names.items()
        ],
        "sections": [
            {
                "id": "ABCDE"[j],
                "place_a": path[0],
                "place_b": path[-1],
                "tracks": "double" if j == 2 else "single",
                "parts": [
                    {"id": f"p{j}-{k}", "from_place": a, "to_place": path[k + 1]}
                    for k, a in enumerate(path[:-1])
                ],
            }
            for j, path in enumerate(paths)
        ],
        "trains": trains,
        "display": {
            "graph_pages": [
                {"id": "main", "name": "Huvudlinjen", "places": main},
                {
                    "id": "back",
                    "name": "Omvänd linje",
                    "places": main[::-1],
                    "distances": [0, 7, 12, 12.2, 12.4, 12.6, 26],
                },
                {"id": "branch", "name": "Mellby – Sjöhagen", "places": paths[4]},
            ]
        },
    }
)
draft = Draft(meet=package.meet, package=package)
result = Check(revision=draft.revision, findings=check(draft))
print(json.dumps({"draft": draft.model_dump(mode="json"), "check": result.model_dump(mode="json")}))
