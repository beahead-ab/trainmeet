"""Källan till exportprovet: en påhittad plan, Provbanan Norrby–Sörvik, skriven för hand.

Den här filen är inte en export. Den är planen som planeringsprogrammet själv ska läsa in och
spara: Planner 1.4.7 läser den med sina egna inställningar och skriver den gamla exporten, och
Planner 1.7.1 och 1.10.0 läser den gamla exporten och skriver sina (exportera.sh, README.md).

Planen har allt som importen ska bevisa: en bemannad station, en fjärrstyrd station, en
hållplats inne i en klareringssträcka, en skuggstation, ett industriområde vid ett stickspår
utan klarering, tåg som går över midnatt och tåg som börjar efter midnatt, olika trafikdagar,
samma tågnummer hos två bolag samma dag, en växling, förarturer och lokomlopp. Den har också
påhittade deltagare, fordonsbidrag och en ägare, som importen aldrig får läsa.

Planen skrivs som programmet skrev den före 1.5.0: .NET:s referensbevarande JSON, där ett objekt
som nämns igen blir {"$ref": id}. Bara standardbiblioteket.

    python integrationer/tests/fixtures/planner/kalla.py > kalla.json
"""

from __future__ import annotations

import json
import sys
from typing import Any

DAGLIGEN = 0b1111111 | (0b1111111 << 7)
VARDAGAR = 0b0011111 | (0b0011111 << 7)
HELG = 0b1100000 | (0b1100000 << 7)
MAN_ONS_FRE = 0b0010101 | (0b0010101 << 7)


class Plan:
    """Objekten i planen. Ett objekt som används på flera ställen är samma Python-objekt, och
    skrivs som {"$ref": id} efter första gången, som ReferenceHandler.Preserve gör."""

    def __init__(self) -> None:
        self.stationer: dict[str, dict[str, Any]] = {}
        self.spar: dict[tuple[str, str], dict[str, Any]] = {}
        self.strackor: dict[tuple[str, str], dict[str, Any]] = {}
        self.anrop: dict[tuple[str, int], dict[str, Any]] = {}
        self.nasta = {"plats": 0, "spar": 0, "stracka": 0, "tag": 0, "anrop": 0, "not": 0}

    def id(self, slag: str) -> int:
        self.nasta[slag] += 1
        return self.nasta[slag]

    def plats(self, kod: str, namn: str, typ: str, spar: list[str], **mer: Any) -> dict[str, Any]:
        plats = {
            "$type": typ,
            "Id": self.id("plats"),
            "Name": namn,
            "Signature": kod,
            "CountryId": 1,
            **mer,
            "Tracks": [],
        }
        for ordning, spar_namn in enumerate(spar, start=1):
            schemalagt = not spar_namn.startswith("~")
            spar_namn = spar_namn.lstrip("~")
            spar_objekt = {
                "Id": self.id("spar"),
                "Number": spar_namn,
                "DisplayOrder": ordning,
                "IsScheduled": schemalagt,
                "IsMain": ordning == 1,
            }
            plats["Tracks"].append(spar_objekt)
            self.spar[(kod, spar_namn)] = spar_objekt
        self.stationer[kod] = plats
        return plats

    def stracka(self, a: str, b: str, km: float, spar: int = 1) -> dict[str, Any]:
        stracka = {
            "Id": self.id("stracka"),
            "StartId": self.stationer[a]["Id"],
            "Start": self.stationer[a],
            "EndId": self.stationer[b]["Id"],
            "End": self.stationer[b],
            "Distance": km,
            "TracksCount": spar,
            "Speed": 80,
        }
        self.strackor[(a, b)] = stracka
        return stracka

    def tag(
        self,
        nummer: int,
        kategori: dict[str, Any],
        dagar: int,
        anrop: list[tuple[str, str, str, str]],
        bolag: dict[str, Any] | None = None,
        noter: dict[int, str] | None = None,
    ) -> dict[str, Any]:
        """Anropen är (plats, spår, ankomst, avgång); ankomst och avgång lika är en passage."""
        tag_id = self.id("tag")
        tag = {
            "Id": tag_id,
            "Number": nummer,
            "CategoryId": kategori["Id"],
            "CompanyId": bolag["Id"] if bolag else None,
            "Sessions": dagar,
            "Calls": [],
        }
        sista = len(anrop) - 1
        for ordning, (kod, spar, ankomst, avgang) in enumerate(anrop, start=1):
            index = ordning - 1
            anrop_id = self.id("anrop")
            spar_objekt = self.spar[(kod, spar)]
            uppehall = {
                "Id": anrop_id,
                "TrackId": spar_objekt["Id"],
                "Track": spar_objekt,
                "TrainId": tag_id,
                "Train": tag,
                "Sequence": ordning,
                "Arrival": ankomst,
                "Departure": avgang,
                "IsArrival": index > 0 and ankomst != avgang,
                "IsDeparture": index < sista and ankomst != avgang,
                "Notes": [],
            }
            if noter and index in noter:
                uppehall["Notes"].append(
                    {
                        "$type": "TextCallNote",
                        "Id": self.id("not"),
                        "Texts": [{"Text": noter[index], "LanguageCode": "sv"}],
                        "StationCallId": anrop_id,
                    }
                )
            tag["Calls"].append(uppehall)
            self.anrop[(str(nummer) + (bolag["Signature"] if bolag else ""), index)] = uppehall
        return tag

    def del_(self, tag: str, fran: int = 0, till: int = -1) -> dict[str, Any]:
        """En del av ett tåg från ett anrop till ett annat, för förarturer och omlopp."""
        anrop = [v for (t, _i), v in sorted(self.anrop.items()) if t == tag]
        anrop.sort(key=lambda a: a["Sequence"])
        start, slut = anrop[fran], anrop[till]
        return {"FromId": start["Id"], "From": start, "ToId": slut["Id"], "To": slut}


def plan() -> dict[str, Any]:
    p = Plan()
    skg = p.plats("Skg", "Skuggan", "Station", ["11", "12", "13"], IsShadow=True, IsManned=True)
    nby = p.plats(
        "Nby",
        "Norrby",
        "Station",
        ["1", "2", "3", "~4"],
        IsManned=True,
        Owner="Provägare Norrby",
        PhoneNumber=201,
        Instructions="[se]\nRing tågklareraren före avgång.\n[da]\nRing før afgang.",
    )
    mla = p.plats("Mlå", "Mellanå", "Station", ["1", "2"], IsManned=False, ControlledBy=nby)
    p.plats("Ekh", "Ekhult", "Other", ["1"])
    svk = p.plats("Svk", "Sörvik", "Station", ["1", "2", "3"], IsManned=True, PhoneNumber=202)
    p.plats(
        "Fab",
        "Fabriken",
        "IndustrialArea",
        ["A", "B"],
        CargoServedFrom=svk,
        HasCargoExchange=True,
    )
    del mla, skg

    s_skg_nby = p.stracka("Skg", "Nby", 4.0, spar=2)
    s_nby_mla = p.stracka("Nby", "Mlå", 6.5)
    s_mla_ekh = p.stracka("Mlå", "Ekh", 3.0)
    s_ekh_svk = p.stracka("Ekh", "Svk", 3.5)
    s_svk_fab = p.stracka("Svk", "Fab", 0.8)
    del s_svk_fab

    nta = {"Id": 1, "Name": "Nordbanans Trafik", "Signature": "NTA", "CountryId": 1}
    gbg = {"Id": 2, "Name": "Godsbolaget", "Signature": "GB", "CountryId": 1}
    regional = {
        "Id": 1,
        "Prefix": "Rt",
        "Content": 1,
        "IsShunting": False,
        "Name": "Regionaltåg",
        "Color": "#1f6fb2",
        "CompanyId": 1,
    }
    gods = {
        "Id": 2,
        "Prefix": "Gt",
        "Content": 2,
        "IsShunting": False,
        "Name": "Godståg",
        "Color": "#8a5a00",
        "CompanyId": 2,
    }
    vaxling = {
        "Id": 3,
        "Prefix": "Vxl",
        "Content": 2,
        "IsShunting": True,
        "Name": "Växling",
        "CompanyId": 2,
    }

    tagen = [
        # Morgontåget: passage i Mellanå, kort uppehåll i Ekhult, en anmärkning i Norrby.
        p.tag(
            101,
            regional,
            DAGLIGEN,
            [
                ("Skg", "11", "05:05:00", "05:10:00"),
                ("Nby", "1", "05:18:00", "05:20:00"),
                ("Mlå", "1", "05:28:00", "05:28:00"),
                ("Ekh", "1", "05:33:00", "05:34:00"),
                ("Svk", "1", "05:40:00", "05:45:00"),
            ],
            bolag=nta,
            noter={1: "Möte med 102 i Norrby."},
        ),
        p.tag(
            102,
            regional,
            VARDAGAR,
            [
                ("Svk", "2", "05:50:00", "05:55:00"),
                ("Ekh", "1", "06:01:00", "06:02:00"),
                ("Mlå", "2", "06:08:00", "06:10:00"),
                ("Nby", "2", "06:18:00", "06:20:00"),
                ("Skg", "12", "06:28:00", "06:30:00"),
            ],
            bolag=nta,
        ),
        # Helgtåget med samma nummer som ett godståg från ett annat bolag samma dag (F9).
        p.tag(
            301,
            regional,
            HELG,
            [
                ("Nby", "1", "10:00:00", "10:05:00"),
                ("Mlå", "1", "10:13:00", "10:15:00"),
                ("Svk", "1", "10:27:00", "10:30:00"),
            ],
            bolag=nta,
        ),
        p.tag(
            301,
            gods,
            DAGLIGEN,
            [
                ("Svk", "3", "11:00:00", "11:10:00"),
                ("Mlå", "2", "11:25:00", "11:27:00"),
                ("Nby", "3", "11:40:00", "11:45:00"),
            ],
            bolag=gbg,
        ),
        # Nattgodståget: avgår före midnatt, möter midnatt i Mellanå och kommer fram efter.
        p.tag(
            201,
            gods,
            MAN_ONS_FRE,
            [
                ("Nby", "3", "23:30:00", "23:40:00"),
                ("Mlå", "2", "23:55:00", "1.00:02:00"),
                ("Ekh", "1", "1.00:08:00", "1.00:08:00"),
                ("Svk", "3", "1.00:20:00", "1.00:30:00"),
            ],
            bolag=gbg,
        ),
        # Tåget tillbaka börjar efter midnatt. Programmet håller ett tåg på det dygn det börjar
        # (PlaceTimesAfterMidnight i modellen), så tiderna står utan dag, som det sparar dem.
        p.tag(
            202,
            gods,
            MAN_ONS_FRE,
            [
                ("Svk", "3", "00:50:00", "01:00:00"),
                ("Mlå", "1", "01:15:00", "01:18:00"),
                ("Nby", "3", "01:35:00", "01:40:00"),
            ],
            bolag=gbg,
        ),
        # Växlingen vid Fabriken: blir växlingsuppgifter, inte ett tåg.
        p.tag(
            901,
            vaxling,
            VARDAGAR,
            [
                ("Svk", "3", "07:00:00", "07:05:00"),
                ("Fab", "A", "07:15:00", "07:40:00"),
                ("Svk", "3", "07:50:00", "07:55:00"),
            ],
            bolag=gbg,
        ),
    ]

    # Loken och motorvagnen går i omlopp. Förarna kör delar av samma omlopp, och programmet
    # håller då samma tågdel i båda: i den gamla filen en referens, i den nya ett id (partIds).
    omlopp_1: dict[str, Any] = {"Id": 1, "Number": 1, "Parts": [p.del_("101NTA"), p.del_("102NTA")]}
    omlopp_2: dict[str, Any] = {
        "Id": 2,
        "Number": 2,
        "Parts": [p.del_("301GB"), p.del_("201GB"), p.del_("202GB")],
    }
    for omlopp in (omlopp_1, omlopp_2):
        for del_ in omlopp["Parts"]:
            del_.update({"Id": 0, "ScheduleId": omlopp["Id"], "Schedule": omlopp})
    # Helgens 301 går inte i något omlopp; förarturen har tågdelen själv.
    egen = p.del_("301NTA")
    egen["Id"] = 0
    forarturer = [
        {
            "Id": 1,
            "Identity": "1",
            "Sessions": DAGLIGEN,
            "Difficulty": 1,
            "StaffCount": 1,
            "Parts": list(omlopp_1["Parts"]),
            "Notes": [],
        },
        {
            "Id": 2,
            "Identity": "2",
            "Sessions": MAN_ONS_FRE,
            "Difficulty": 3,
            "StaffCount": 1,
            "Parts": omlopp_2["Parts"][1:],
            "Notes": [],
        },
        {
            "Id": 3,
            "Identity": "3",
            "Sessions": HELG,
            "Difficulty": 2,
            "StaffCount": 1,
            "Parts": [egen],
            "Notes": [],
        },
    ]
    fordon: list[dict[str, Any]] = [
        {
            "Id": 1,
            "Number": 1,
            "NumberOfUnits": 1,
            "ObjectType": 2,
            "TractionType": 4,
            "Class": "X11",
            "CompanyId": 1,
            "Remark": "Lånas av Provperson Två",
            "ScheduleAssignments": [
                {"Id": 1, "Sessions": DAGLIGEN, "ScheduledObjectId": 1, "ScheduleId": 1}
            ],
        },
        {
            "Id": 2,
            "Number": 2,
            "NumberOfUnits": 1,
            "ObjectType": 1,
            "TractionType": 3,
            "Class": "T44",
            "CompanyId": 2,
            "ScheduleAssignments": [
                {"Id": 2, "Sessions": DAGLIGEN, "ScheduledObjectId": 2, "ScheduleId": 2}
            ],
        },
    ]
    fordon[0]["ScheduleAssignments"][0]["Schedule"] = omlopp_1
    fordon[1]["ScheduleAssignments"][0]["Schedule"] = omlopp_2

    layout = {
        "Id": 1,
        "Name": "Provbanan",
        "Settings": {
            "General": {
                "UseDays": True,
                "StartDay": 1,
                "MaxSessions": 2,
                "ValidFrom": "2027-03-12",
                "ValidTo": "2027-03-14",
                "RunsOverMidnight": True,
                "FirstSessionStartTime": "05:00:00",
            },
            "TimeAndSpeed": {"FastClockSpeed": 4},
        },
        "Countries": [1],
        "Companies": [nta, gbg],
        "Regions": [],
        "OperationLocations": list(p.stationer.values()),
        "TrackStretches": list(p.strackor.values()),
        "TimetableStretches": [
            {
                "Id": 1,
                "Number": "1",
                "Description": "Nordbanan",
                "Color": "#1f6fb2",
                "Stretches": [s_skg_nby, s_nby_mla, s_mla_ekh, s_ekh_svk],
            }
        ],
        "DispatchStretches": [
            {
                "Id": 1,
                "From": p.stationer["Skg"],
                "To": p.stationer["Nby"],
                "Stretches": [s_skg_nby],
            },
            {
                "Id": 2,
                "From": p.stationer["Nby"],
                "To": p.stationer["Mlå"],
                "Stretches": [s_nby_mla],
            },
            {
                "Id": 3,
                "From": p.stationer["Mlå"],
                "To": p.stationer["Svk"],
                "Stretches": [s_mla_ekh, s_ekh_svk],
            },
        ],
        "TopologyPositions": [
            {"LocationId": p.stationer["Nby"]["Id"], "X": 100, "Y": 40},
            {"LocationId": p.stationer["Svk"]["Id"], "X": 300, "Y": 40},
        ],
    }
    return {
        "Id": 1,
        "Name": "Provbanan",
        "Timetable": {
            "Id": 1,
            "Name": "Provbanan",
            "Layout": layout,
            "TrainCategories": [regional, gods, vaxling],
            "Trains": tagen,
        },
        "GeneralInstructions": "[se]\nKör försiktigt i Ekhult.\n[/se]",
        "Program": "Fredag 18:00: banan öppnar.",
        "ScheduledObjects": fordon,
        "Schedules": [omlopp_1, omlopp_2],
        "DriverDuties": forarturer,
        "Participants": [
            {"Id": 1, "Name": "Provperson Ett"},
            {"Id": 2, "Name": "Provperson Två"},
        ],
        "VehicleContributions": [
            {
                "ScheduledObjectId": 1,
                "Note": "Provperson Två har med sig motorvagnen.",
                "Contributors": [{"ParticipantId": 2, "DccAddress": 1101, "Note": "Egen X11"}],
            }
        ],
        "OtherVehicles": [],
    }


def preserve(value: Any) -> Any:
    """Som ReferenceHandler.Preserve: ett objekt som har setts förut blir {"$ref": id}. Bara
    objekt som nämns mer än en gång får ett $id, så att källan går att läsa."""
    antal: dict[int, int] = {}

    def rakna(v: Any) -> None:
        if isinstance(v, dict):
            antal[id(v)] = antal.get(id(v), 0) + 1
            if antal[id(v)] == 1:
                for barn in v.values():
                    rakna(barn)
        elif isinstance(v, list):
            for barn in v:
                rakna(barn)

    rakna(value)
    sedda: dict[int, str] = {}

    def skriv(v: Any) -> Any:
        if isinstance(v, dict):
            if id(v) in sedda:
                return {"$ref": sedda[id(v)]}
            ut: dict[str, Any] = {}
            if antal[id(v)] > 1:
                sedda[id(v)] = str(len(sedda) + 1)
                ut["$id"] = sedda[id(v)]
            for nyckel, barn in v.items():
                ut[nyckel] = skriv(barn)
            return ut
        if isinstance(v, list):
            return [skriv(barn) for barn in v]
        return v

    return skriv(value)


if __name__ == "__main__":
    json.dump(preserve(plan()), sys.stdout, ensure_ascii=False, indent=1)
    sys.stdout.write("\n")
