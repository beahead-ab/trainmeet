"""Writes the JSON Schemas in contracts/schemas from the models. The models are the source.

    uv run python -m contracts.generate          # write the schemas
    uv run python -m contracts.generate --check  # exit 1 if a schema is out of date

The tests run the check, so a model and its schema can never disagree on main.
The Hub's HTTP API is described in openapi.json and TrainMeet Catalog's in
catalog.openapi.json, since Catalog is a service of its own (C16). TrainMeet CAD, also a service
of its own (CAD-14), has cad.openapi.json.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from pydantic import BaseModel
from pydantic.json_schema import JsonSchemaValue

from contracts import (
    cad,
    catalog,
    drift,
    driver,
    driver_card,
    hub,
    meet,
    pi_remote,
    pi_stations,
    planning,
    screen,
    station,
    station_model,
    station_outside,
    sync,
    terminal,
    tkl,
    tokens,
)
from contracts import id as id_api

SCHEMA_DIR = Path(__file__).parent / "schemas"
OPENAPI = SCHEMA_DIR.parent / "openapi.json"
CATALOG_OPENAPI = SCHEMA_DIR.parent / "catalog.openapi.json"
CATALOG_PREFIX = "trainmeet.catalog-"
ID_OPENAPI = SCHEMA_DIR.parent / "id.openapi.json"
ID_PREFIX = "trainmeet.id-"
TKL_OPENAPI = SCHEMA_DIR.parent / "tkl.openapi.json"
TKL_PREFIX = "trainmeet.tkl-"
CAD_OPENAPI = SCHEMA_DIR.parent / "cad.openapi.json"
CAD_PREFIX = "trainmeet.cad-"
# TKL's station file (<station>.tkl.json), read and written by TKL alone. It is a schema of its
# own; TKL's API takes it when Studio imports a model, so it is in tkl.openapi.json only.
STATION_MODEL = "trainmeet.station-model-1"
BASE_URL = "https://github.com/beahead-ab/trainmeet/blob/main/contracts/schemas/"

# File stem -> model. The stem says the contract, its version and the message.
CONTRACTS: dict[str, type[BaseModel]] = {
    "trainmeet.meet-1": meet.MeetPackage,
    "trainmeet.station-outside-1": station_outside.StationOutside,
    STATION_MODEL: station_model.StationModel,
    "trainmeet.station-1.connect-request": station.ConnectRequest,
    "trainmeet.station-1.connect-reply": station.ConnectReply,
    "trainmeet.station-1.command": station.Command,
    "trainmeet.station-1.reply": station.Reply,
    "trainmeet.station-1.snapshot": station.Snapshot,
    "trainmeet.station-1.event": station.Event,
    "trainmeet.station-1.push-token": station.PushToken,
    "trainmeet.station-1.notice": station.Notice,
    "trainmeet.station-1.exit-answer": station.ExitAnswer,
    "trainmeet.station-1.track-answer": station.TrackAnswer,
    "trainmeet.station-1.track-display-change": station.TrackDisplayChange,
    "trainmeet.station-1.overview": station.Overview,
    "trainmeet.tkl-1.state": tkl.TklState,
    "trainmeet.tkl-1.program": tkl.TklProgram,
    "trainmeet.tkl-1.update": tkl.TklUpdate,
    "trainmeet.tkl-1.setup": tkl.TklSetUp,
    "trainmeet.tkl-1.unlock": tkl.TklUnlock,
    "trainmeet.tkl-1.pin-change": tkl.TklPinChange,
    "trainmeet.tkl-1.studio": tkl.TklStudio,
    "trainmeet.tkl-1.found-hub": tkl.FoundHub,
    "trainmeet.tkl-1.connect": tkl.TklConnect,
    "trainmeet.tkl-1.connection": tkl.TklConnection,
    "trainmeet.tkl-1.view": tkl.TklView,
    "trainmeet.tkl-1.command": tkl.TklCommand,
    "trainmeet.tkl-1.id-state": tkl.TklIdState,
    "trainmeet.tkl-1.save": tkl.TklSave,
    "trainmeet.tkl-1.saved": tkl.TklSaved,
    # TKL i molnet (#88, TKL5): the account, Dina stationer and the meets through the relay.
    "trainmeet.tkl-1.cloud-stations": tkl.TklCloudStations,
    "trainmeet.tkl-1.station-card": tkl.TklStationCard,
    "trainmeet.tkl-1.station-share": tkl.TklStationShare,
    "trainmeet.tkl-1.new-station": tkl.TklNewStation,
    "trainmeet.tkl-1.meets": tkl.TklMeets,
    "trainmeet.tkl-1.track-plan": tkl.TklTrackPlan,
    "trainmeet.tkl-1.station-plan": tkl.TklStationPlan,
    "trainmeet.tkl-1.reference": tkl.TklReference,
    "trainmeet.tkl-1.drawing": tkl.TklDrawing,
    "trainmeet.tkl-1.rita": tkl.TklRita,
    "trainmeet.tkl-1.jmri": tkl.TklJmri,
    # Ladda upp ritning (#89 del c4): the drawing read by TrainMeet CAD, through TKL.
    "trainmeet.tkl-1.upload": tkl.TklUpload,
    # Från CAD (#89 del d2): an assembly or a module from TrainMeet CAD, through TKL.
    "trainmeet.tkl-1.from-cad": tkl.TklFromCad,
    "trainmeet.tkl-1.cad-import": tkl.TklCadImport,
    "trainmeet.tkl-1.cad-review": tkl.TklCadReview,
    # Studio, Dela stationen (#87 del b).
    "trainmeet.tkl-1.dela": tkl.TklDela,
    "trainmeet.tkl-1.dela-edit": tkl.TklDelaEdit,
    "trainmeet.tkl-1.manover": tkl.TklManover,
    "trainmeet.tkl-1.interlocking": tkl.TklInterlocking,
    "trainmeet.tkl-1.interlocking-answer": tkl.TklAnswer,
    "trainmeet.tkl-1.interlocking-wait": tkl.TklWait,
    "trainmeet.tkl-1.interlocking-targets": tkl.TklTargets,
    "trainmeet.tkl-1.route-ask": tkl.TklRouteAsk,
    "trainmeet.tkl-1.route-ref": tkl.TklRouteRef,
    "trainmeet.tkl-1.emergency-release": tkl.TklEmergencyRelease,
    "trainmeet.tkl-1.lever-ask": tkl.TklLeverAsk,
    "trainmeet.tkl-1.train-put": tkl.TklTrainPut,
    "trainmeet.tkl-1.train-ref": tkl.TklTrainRef,
    "trainmeet.tkl-1.reset": tkl.TklReset,
    "trainmeet.tkl-1.function-ask": tkl.TklFunctionAsk,
    # Delställverk (#87, TKL97–TKL103).
    "trainmeet.tkl-1.part-reply": tkl.TklPartReply,
    "trainmeet.tkl-1.part-ref": tkl.TklPartRef,
    "trainmeet.tkl-1.part-street-ask": tkl.TklPartStreetAsk,
    "trainmeet.tkl-1.part-request-ask": tkl.TklPartRequestAsk,
    "trainmeet.tkl-1.part-request-ref": tkl.TklPartRequestRef,
    "trainmeet.tkl-1.part-fika": tkl.TklPartFika,
    "trainmeet.tkl-1.part-trains": tkl.TklPartTrains,
    "trainmeet.tkl-1.part-message": tkl.TklPartMessage,
    "trainmeet.tkl-1.ready-ask": tkl.TklReadyAsk,
    "trainmeet.tkl-1.ready-move": tkl.TklReadyMove,
    "trainmeet.tkl-1.ready-ref": tkl.TklReadyRef,
    # Studio's Koppla in at level 3 (#85): LocoNet, only in a local TKL.
    "trainmeet.tkl-1.koppla-in": tkl.TklKopplaIn,
    "trainmeet.tkl-1.port": tkl.TklPort,
    "trainmeet.tkl-1.loconet-connect": tkl.TklLoconetConnect,
    "trainmeet.tkl-1.card-module": tkl.TklCardModule,
    "trainmeet.tkl-1.object-change": tkl.TklObjectChange,
    "trainmeet.tkl-1.learn-ask": tkl.TklLearnAsk,
    "trainmeet.tkl-1.learn-answer": tkl.TklLearnAnswer,
    "trainmeet.tkl-1.level-ask": tkl.TklLevelAsk,
    "trainmeet.tkl-1.listen": tkl.TklListen,
    "trainmeet.tkl-1.pretend-ask": tkl.TklPretendAsk,
    # Studio's Prova (#85 del c): the simulated test, Klart and Provkör.
    "trainmeet.tkl-1.prova": tkl.TklProva,
    "trainmeet.tkl-1.provkor-answer": tkl.TklProvkorAnswer,
    # Stream Deck (#86 del a)
    "trainmeet.tkl-1.deck-model": tkl.TklDeckModel,
    "trainmeet.tkl-1.deck-profile": tkl.TklDeckProfile,
    "trainmeet.tkl-1.deck-open": tkl.TklDeckOpen,
    "trainmeet.tkl-1.deck-view": tkl.TklDeckView,
    "trainmeet.tkl-1.deck-press": tkl.TklDeckPress,
    "trainmeet.tkl-1.deck-dial": tkl.TklDeckDialAsk,
    "trainmeet.tkl-1.deck-touch": tkl.TklDeckTouch,
    "trainmeet.tkl-1.deck-pin": tkl.TklDeckPin,
    "trainmeet.tkl-1.deck-favourites": tkl.TklDeckFavourites,
    # Stream Deck (#86 del b): real decks over USB and WebHID
    "trainmeet.tkl-1.decks": tkl.TklDecks,
    # Stream Deck (#86 del c): Studio, Inställningar, Stream Deck
    "trainmeet.tkl-1.deck-deviations": tkl.TklDeckDeviations,
    "trainmeet.tkl-1.deck-studio": tkl.TklDeckStudio,
    # Fjärrstyrning, the station's side (#36 del b): Studio and the automats on the spot.
    "trainmeet.tkl-1.fjarr-choice": tkl.TklFjarrChoice,
    "trainmeet.tkl-1.fjarr-studio": tkl.TklFjarrStudio,
    "trainmeet.tkl-1.automat-ask": tkl.TklAutomatAsk,
    "trainmeet.tkl-1.deck-edit": tkl.TklDeckEdit,
    "trainmeet.tkl-1.deck-suggest": tkl.TklDeckSuggest,
    "trainmeet.tkl-1.deck-prova": tkl.TklDeckProva,
    "trainmeet.tkl-1.deck-prova-ask": tkl.TklDeckProvaAsk,
    "trainmeet.tkl-1.deck-change": tkl.TklDeckChange,
    "trainmeet.tkl-1.deck-status": tkl.TklDeckStatus,
    # Fjärrstyrning (#36 del c): the remote interlocking and the fjärrbild
    "trainmeet.tkl-1.remote-setup": tkl.TklRemoteSetUp,
    "trainmeet.tkl-1.remote-areas": tkl.TklRemoteAreas,
    "trainmeet.tkl-1.remote-connect": tkl.TklRemoteConnect,
    "trainmeet.tkl-1.fjarr": tkl.TklFjarr,
    "trainmeet.terminal16.hello": terminal.Hello,
    "trainmeet.terminal16.presence": terminal.Presence,
    "trainmeet.terminal16.alive": terminal.Alive,
    "trainmeet.terminal16.key-press": terminal.KeyPress,
    "trainmeet.terminal16.frame": terminal.Frame,
    "trainmeet.terminal16.frame-message": terminal.FrameMessage,
    "trainmeet.terminal16.ack": terminal.Ack,
    "trainmeet.terminal-web-1.login": terminal.WebLogin,
    "trainmeet.terminal-web-1.session": terminal.WebSession,
    "trainmeet.drift-1.start": drift.StartMeet,
    "trainmeet.drift-1.clock": drift.ClockControl,
    "trainmeet.drift-1.take-over": drift.TakeOver,
    "trainmeet.drift-1.new-day": drift.NewDay,
    "trainmeet.drift-1.day-settings": drift.DaySettings,
    "trainmeet.drift-1.day": drift.DayStatus,
    "trainmeet.drift-1.phone": drift.PlacePhone,
    "trainmeet.drift-1.make-change": drift.MakeChange,
    "trainmeet.drift-1.switch": drift.SwitchRequest,
    "trainmeet.drift-1.switch-check": drift.SwitchCheck,
    "trainmeet.drift-1.switch-preview": drift.SwitchPreview,
    "trainmeet.drift-1.approve": drift.Approve,
    "trainmeet.drift-1.refuse": drift.Refuse,
    "trainmeet.drift-1.revoke": drift.Revoke,
    "trainmeet.drift-1.assign": drift.Assign,
    "trainmeet.drift-1.couple-exit": drift.CoupleExit,
    "trainmeet.drift-1.couple-track": drift.CoupleTrack,
    "trainmeet.drift-1.client": drift.Client,
    "trainmeet.drift-1.event": drift.DriftEvent,
    "trainmeet.drift-1.now": drift.Now,
    "trainmeet.drift-1.tellurian-log": drift.TellurianLogEntry,
    "trainmeet.drift-1.joining": drift.Joining,
    "trainmeet.drift-1.refusal": drift.Refusal,
    "trainmeet.drift-1.archived-run": drift.ArchivedRun,
    "trainmeet.drift-1.archived-log": drift.ArchivedLog,
    "trainmeet.drift-1.automation-settings": drift.AutomationSettings,
    "trainmeet.drift-1.automation-place": drift.AutomationPlace,
    "trainmeet.drift-1.automation": drift.AutomationStatus,
    "trainmeet.drift-1.preview": drift.Preview,
    "trainmeet.drift-1.preview-clients": drift.PreviewClients,
    "trainmeet.drift-1.driver-settings": drift.DriverSettings,
    "trainmeet.drift-1.service": drift.ServiceRef,
    "trainmeet.driver-1.join": driver.DriverJoin,
    "trainmeet.driver-1.id-profile": driver.MyDriverCard,
    "trainmeet.driver-1.keep-profile": driver.KeepDriverCard,
    "trainmeet.driver-1.session": driver.DriverSession,
    "trainmeet.driver-1.me": driver.DriverMe,
    "trainmeet.driver-1.profile": driver.DriverProfile,
    "trainmeet.driver-1.services": driver.ServiceList,
    "trainmeet.driver-1.korplan": driver.Korplan,
    "trainmeet.driver-1.check-in": driver.CheckIn,
    "trainmeet.driver-1.framme": driver.Framme,
    "trainmeet.driver-1.message-send": driver.DriverMessageSend,
    "trainmeet.driver-1.message": driver.DriverMessage,
    "trainmeet.driver-1.clock": driver.DriverClock,
    "trainmeet.driver-1.train-position": driver.TrainPosition,
    "trainmeet.driver-1.presence": driver.DriverPresence,
    "trainmeet.driver-1.map": driver.DriverMap,
    "trainmeet.driver-1.wait": driver.DriverWait,
    "trainmeet.driver-1.instructions": driver.Instructions,
    "trainmeet.driver-1.overview": driver.DriverOverview,
    "trainmeet.driver-1.hand-out": driver.HandOut,
    "trainmeet.driver-1.take-back": driver.TakeBack,
    "trainmeet.driver-1.paper": driver.PaperService,
    "trainmeet.driver-1.paper-comparison": driver.PaperComparison,
    "trainmeet.driver-1.paper-price": driver.PaperPrice,
    "trainmeet.driver-1.paper-approve": driver.PaperApprove,
    "trainmeet.driver-1.paper-reject": driver.PaperReject,
    "trainmeet.driver-1.paper-reading": driver.PaperReadingSettings,
    "trainmeet.driver-1.paper-reading-change": driver.PaperReadingChange,
    "trainmeet.screen-1.login": screen.ScreenLogin,
    "trainmeet.screen-1.output": screen.ScreenOutput,
    "trainmeet.screen-1.session": screen.ScreenSession,
    "trainmeet.screen-1.show": screen.ShowView,
    "trainmeet.screen-1.picture": screen.ScreenPicture,
    "trainmeet.screen-1.clock-face": screen.ClockFaceShow,
    "trainmeet.hub-1.info": hub.HubInfo,
    "trainmeet.hub-1.setup": hub.SetUp,
    "trainmeet.hub-1.login": hub.LogIn,
    "trainmeet.hub-1.session": hub.Session,
    "trainmeet.hub-1.rename": hub.Rename,
    "trainmeet.hub-1.language": hub.LanguageChange,
    "trainmeet.hub-1.pin-change": hub.PinChange,
    "trainmeet.hub-1.wifi-status": hub.WifiStatus,
    "trainmeet.hub-1.wifi-profile-change": hub.WifiProfileChange,
    "trainmeet.hub-1.wifi-action": hub.WifiAction,
    "trainmeet.hub-1.update-status": hub.UpdateStatus,
    "trainmeet.hub-1.meet-wifi": hub.MeetWifi,
    "trainmeet.hub-1.meet-wifi-change": hub.MeetWifiChange,
    "trainmeet.hub-1.clock-source": hub.ClockSourceSettings,
    "trainmeet.hub-1.clock-source-change": hub.ClockSourceChange,
    "trainmeet.hub-1.tellurian": hub.TellurianSettings,
    "trainmeet.hub-1.tellurian-change": hub.TellurianChange,
    "trainmeet.hub-1.shared-wifi": hub.SharedWifi,
    "trainmeet.hub-1.participant": hub.Participant,
    "trainmeet.hub-1.version": hub.Version,
    "trainmeet.hub-1.ai-service": hub.AiService,
    "trainmeet.hub-1.ai-service-change": hub.AiServiceChange,
    "trainmeet.hub-1.code-login": hub.CodeLogIn,
    "trainmeet.hub-1.logged-out": hub.LoggedOut,
    "trainmeet.hub-1.one-time-code-request": hub.OneTimeCodeRequest,
    "trainmeet.hub-1.one-time-code": hub.OneTimeCode,
    "trainmeet.hub-1.given-code": hub.GivenCode,
    "trainmeet.hub-1.let-in": hub.LetIn,
    "trainmeet.planning-1.import": planning.ImportResult,
    "trainmeet.planning-1.draft": planning.Draft,
    "trainmeet.planning-1.new-meet": planning.NewMeet,
    "trainmeet.planning-1.id-meet-choice": planning.IdMeetChoice,
    "trainmeet.planning-1.meet-summary": planning.MeetSummary,
    "trainmeet.planning-1.changes": planning.Changes,
    "trainmeet.planning-1.add-sections": planning.AddSections,
    "trainmeet.planning-1.clock-check": planning.ClockCheck,
    "trainmeet.planning-1.clock-stamps": planning.ClockStamps,
    "trainmeet.planning-1.clock-style": planning.ClockStyleChoice,
    "trainmeet.planning-1.clock-remove": planning.ClockRemove,
    "trainmeet.planning-1.source-review": planning.SourceReview,
    "trainmeet.planning-1.import-preview": planning.ImportPreview,
    "trainmeet.planning-1.answer": planning.Answer,
    "trainmeet.planning-1.reviewed-draft": planning.ReviewedDraft,
    "trainmeet.planning-1.double-track-answer": planning.DoubleTrackAnswer,
    "trainmeet.planning-1.let-stand": planning.LetStand,
    "trainmeet.planning-1.check": planning.Check,
    "trainmeet.planning-1.track-picture": planning.TrackPicture,
    "trainmeet.planning-1.ai-pages": planning.AiPages,
    "trainmeet.planning-1.version": planning.Version,
    "trainmeet.planning-1.publication": planning.Publication,
    "trainmeet.planning-1.published-version": planning.PublishedVersion,
    "trainmeet.planning-1.version-comparison": planning.VersionComparison,
    "trainmeet.planning-1.proposal": planning.Proposal,
    "trainmeet.planning-1.station-proposal": planning.StationProposal,
    "trainmeet.planning-1.cad-assemblies": planning.CadAssemblies,
    "trainmeet.sync-1.hello": sync.Hello,
    "trainmeet.sync-1.link-code": sync.LinkCode,
    "trainmeet.sync-1.link-request": sync.LinkRequest,
    "trainmeet.sync-1.link": sync.Link,
    "trainmeet.sync-1.version-list": sync.VersionList,
    "trainmeet.sync-1.follower": sync.Follower,
    "trainmeet.sync-1.cloud-link": sync.CloudLink,
    "trainmeet.sync-1.cloud-link-change": sync.CloudLinkChange,
    "trainmeet.sync-1.link-attempt-start": sync.LinkAttemptStart,
    "trainmeet.sync-1.link-attempt-started": sync.LinkAttemptStarted,
    "trainmeet.sync-1.link-meet-choice": sync.LinkMeetChoice,
    "trainmeet.sync-1.link-attempt": sync.LinkAttempt,
    "trainmeet.sync-1.link-choice": sync.LinkChoice,
    "trainmeet.sync-1.link-chosen": sync.LinkChosen,
    "trainmeet.sync-1.link-redeem": sync.LinkRedeem,
    "trainmeet.sync-1.run-events": sync.RunEvents,
    "trainmeet.sync-1.run-ack": sync.RunAck,
    "trainmeet.sync-1.run-feed": sync.RunFeed,
    "trainmeet.sync-1.home": sync.Home,
    "trainmeet.sync-1.home-bundle": sync.HomeBundle,
    "trainmeet.sync-1.sent-version": sync.SentVersion,
    "trainmeet.sync-1.relay-call": sync.RelayCall,
    "trainmeet.sync-1.relay-calls": sync.RelayCalls,
    "trainmeet.sync-1.relay-answer": sync.RelayAnswer,
    "trainmeet.sync-1.push": sync.Push,
    "trainmeet.sync-1.push-batch": sync.PushBatch,
    "trainmeet.sync-1.station-package": sync.StationPackage,
    "trainmeet.sync-1.station-version-info": sync.StationVersionInfo,
    "trainmeet.sync-1.station-versions": sync.StationVersions,
    "trainmeet.sync-1.station-list": sync.StationList,
    "trainmeet.sync-1.station-share": sync.StationShare,
    "trainmeet.sync-1.relay-meets": sync.RelayMeets,
    "trainmeet.sync-1.pi-login-start": sync.PiLoginStart,
    "trainmeet.sync-1.pi-login-started": sync.PiLoginStarted,
    "trainmeet.sync-1.pi-ticket": sync.PiTicket,
    "trainmeet.sync-1.pi-roles-ask": sync.PiRolesAsk,
    "trainmeet.sync-1.pi-roles": sync.PiRoles,
    "trainmeet.sync-1.pi-people-ask": sync.PiPeopleAsk,
    "trainmeet.sync-1.pi-people-gone": sync.PiPeopleGone,
    "trainmeet.catalog-1.version": catalog.CatalogVersion,
    "trainmeet.catalog-1.account": catalog.Account,
    "trainmeet.catalog-1.session": catalog.Session,
    "trainmeet.catalog-1.trial-login": catalog.TrialLogin,
    "trainmeet.catalog-1.fleet-choice": catalog.FleetChoice,
    "trainmeet.catalog-1.vehicle-fields": catalog.VehicleFields,
    "trainmeet.catalog-1.vehicle-change": catalog.VehicleChange,
    "trainmeet.catalog-1.new-vehicle": catalog.NewVehicle,
    "trainmeet.catalog-1.vehicle": catalog.Vehicle,
    "trainmeet.catalog-1.vehicle-list": catalog.VehicleList,
    "trainmeet.catalog-1.move": catalog.Move,
    "trainmeet.catalog-1.lend": catalog.Lend,
    "trainmeet.catalog-1.return": catalog.Return,
    "trainmeet.catalog-1.transfer-request": catalog.TransferRequest,
    "trainmeet.catalog-1.transfer-state": catalog.TransferState,
    "trainmeet.catalog-1.transfer-offer": catalog.TransferOffer,
    "trainmeet.catalog-1.vehicle-event": catalog.VehicleEvent,
    "trainmeet.catalog-1.place": catalog.Place,
    "trainmeet.catalog-1.place-name": catalog.PlaceName,
    "trainmeet.catalog-1.removed": catalog.Removed,
    "trainmeet.catalog-1.problem": catalog.Problem,
    "trainmeet.catalog-1.tag": catalog.Tag,
    "trainmeet.catalog-1.lookup": catalog.Lookup,
    "trainmeet.catalog-1.tag-link": catalog.TagLink,
    "trainmeet.catalog-1.tag-unlink": catalog.TagUnlink,
    "trainmeet.catalog-1.new-label": catalog.NewLabel,
    "trainmeet.catalog-1.tag-event": catalog.TagEvent,
    "trainmeet.catalog-1.new-pending": catalog.NewPending,
    "trainmeet.catalog-1.pending": catalog.PendingState,
    "trainmeet.catalog-1.tell": catalog.Tell,
    "trainmeet.catalog-1.told": catalog.Told,
    "trainmeet.catalog-1.settings": catalog.OwnerSettings,
    "trainmeet.catalog-1.clubmate": catalog.Clubmate,
    "trainmeet.catalog-1.vehicle-history": catalog.VehicleHistory,
    "trainmeet.catalog-1.catalog-export": catalog.CatalogExport,
    "trainmeet.catalog-1.owners-removed": catalog.OwnersRemoved,
    "trainmeet.catalog-1.removed-count": catalog.RemovedCount,
    "trainmeet.catalog-1.picture": catalog.Picture,
    "trainmeet.catalog-1.picture-links": catalog.PictureLinks,
    "trainmeet.catalog-1.storage-use": catalog.StorageUse,
    "trainmeet.catalog-1.background-change": catalog.BackgroundChange,
    "trainmeet.catalog-1.trip-summary": catalog.TripSummary,
    "trainmeet.catalog-1.trip": catalog.Trip,
    "trainmeet.catalog-1.new-trip": catalog.NewTrip,
    "trainmeet.catalog-1.pack-list": catalog.PackList,
    "trainmeet.catalog-1.tick-change": catalog.TickChange,
    "trainmeet.catalog-1.spot-change": catalog.SpotChange,
    "trainmeet.catalog-1.trip-tap": catalog.TripTap,
    "trainmeet.catalog-1.trip-tapped": catalog.TripTapped,
    "trainmeet.catalog-1.reading": catalog.Reading,
    "trainmeet.catalog-1.reading-ask": catalog.ReadingAsk,
    "trainmeet.catalog-1.reading-consent": catalog.ReadingConsent,
    "trainmeet.catalog-1.batch": catalog.Batch,
    "trainmeet.catalog-1.batch-card": catalog.BatchCard,
    "trainmeet.catalog-1.batch-summary": catalog.BatchSummary,
    "trainmeet.catalog-1.batch-ask": catalog.BatchAsk,
    "trainmeet.catalog-1.batch-card-change": catalog.BatchCardChange,
    "trainmeet.catalog-1.batch-approval": catalog.BatchApproval,
    "trainmeet.catalog-1.tellurian-ask": catalog.TellurianAsk,
    "trainmeet.catalog-1.tellurian-import": catalog.TellurianImport,
    "trainmeet.catalog-1.field-register": catalog.FieldRegister,
    "trainmeet.catalog-1.prototype": catalog.Prototype,
    "trainmeet.catalog-1.prototype-list": catalog.PrototypeList,
    "trainmeet.catalog-1.prototype-revision": catalog.PrototypeRevision,
    "trainmeet.catalog-1.prototype-proposal": catalog.PrototypeProposal,
    "trainmeet.catalog-1.prototype-review": catalog.PrototypeReview,
    "trainmeet.catalog-1.prototype-summary": catalog.PrototypeSummary,
    "trainmeet.catalog-1.prototype-link": catalog.PrototypeLink,
    "trainmeet.catalog-1.prototype-overrides": catalog.PrototypeOverrides,
    "trainmeet.catalog-1.vehicle-prototype": catalog.VehiclePrototype,
    "trainmeet.catalog-1.prototype-search-ask": catalog.PrototypeSearchAsk,
    "trainmeet.catalog-1.prototype-search-consent": catalog.PrototypeSearchConsent,
    "trainmeet.catalog-1.prototype-search": catalog.PrototypeSearch,
    "trainmeet.id-1.version": id_api.Version,
    "trainmeet.id-1.session": id_api.Session,
    "trainmeet.id-1.account": id_api.Account,
    "trainmeet.id-1.person": id_api.Person,
    "trainmeet.id-1.club-name": id_api.ClubName,
    "trainmeet.id-1.club": id_api.Club,
    "trainmeet.id-1.club-page": id_api.ClubPage,
    "trainmeet.id-1.member": id_api.Member,
    "trainmeet.id-1.invite": id_api.Invite,
    "trainmeet.id-1.invitation": id_api.Invitation,
    "trainmeet.id-1.answer": id_api.Answer,
    "trainmeet.id-1.fleet-invite": id_api.FleetInvite,
    "trainmeet.id-1.fleet-page": id_api.FleetPage,
    "trainmeet.id-1.owned-resource": id_api.OwnedResource,
    "trainmeet.id-1.resource-kept": id_api.ResourceKept,
    "trainmeet.id-1.resource-access": id_api.ResourceAccess,
    "trainmeet.id-1.resource-page": id_api.ResourcePage,
    "trainmeet.id-1.grant": id_api.Grant,
    "trainmeet.id-1.resource": id_api.Resource,
    "trainmeet.id-1.removed": id_api.Removed,
    "trainmeet.id-1.ticket-request": id_api.TicketRequest,
    "trainmeet.id-1.driver-profile": driver_card.SavedDriver,
    "trainmeet.id-1.save-driver": driver_card.SaveDriver,
    "trainmeet.id-1.ticket": id_api.Ticket,
    "trainmeet.id-1.ticket-keys": id_api.TicketKeys,
    "trainmeet.id-1.token-owner": tokens.TokenOwner,
    "trainmeet.id-1.token-balance": tokens.TokenBalance,
    "trainmeet.id-1.token-reserve": tokens.TokenReserve,
    "trainmeet.id-1.token-draw": tokens.TokenDraw,
    "trainmeet.id-1.token-reservation": tokens.TokenReservation,
    "trainmeet.id-1.meter-image": tokens.MeterImage,
    "trainmeet.id-1.meter-read": tokens.MeterRead,
    "trainmeet.id-1.meter-answer": tokens.MeterAnswer,
    "trainmeet.id-1.meter-search": tokens.MeterSearch,
    "trainmeet.id-1.meter-search-answer": tokens.MeterSearchAnswer,
    "trainmeet.id-1.meter-search-state": tokens.MeterSearchState,
    "trainmeet.id-1.token-package": tokens.TokenPackage,
    "trainmeet.id-1.token-shop": tokens.TokenShop,
    "trainmeet.id-1.token-use": tokens.TokenUse,
    "trainmeet.id-1.token-purchase": tokens.TokenPurchase,
    "trainmeet.id-1.token-checkout": tokens.TokenCheckout,
    "trainmeet.id-1.own-ai-state": tokens.OwnAiState,
    "trainmeet.id-1.own-ai-change": tokens.OwnAiChange,
    "trainmeet.id-1.token-settings": tokens.TokenSettings,
    "trainmeet.id-1.token-month": tokens.TokenMonth,
    "trainmeet.id-1.owner-page": tokens.OwnerPage,
    "trainmeet.id-1.access": id_api.Access,
    "trainmeet.id-1.people-ask": id_api.PeopleAsk,
    "trainmeet.id-1.people-gone": id_api.PeopleGone,
    "trainmeet.id-1.fleet-access": id_api.FleetAccess,
    "trainmeet.id-1.clubmate": id_api.Clubmate,
    "trainmeet.id-1.club-role-change": id_api.ClubRoleChange,
    "trainmeet.id-1.club-brief": id_api.ClubBrief,
    "trainmeet.id-1.removal-plan": id_api.RemovalPlan,
    "trainmeet.id-1.removed-session": id_api.RemovedSession,
    "trainmeet.id-1.remove-account": id_api.RemoveAccount,
    "trainmeet.id-1.account-export": id_api.AccountExport,
    "trainmeet.id-1.help-request": id_api.HelpRequest,
    "trainmeet.id-1.help-sent": id_api.HelpSent,
    "trainmeet.id-1.switcher": id_api.Switcher,
    "trainmeet.id-1.new-meet": id_api.NewMeet,
    "trainmeet.id-1.meet": id_api.Meet,
    "trainmeet.id-1.meet-page": id_api.MeetPage,
    "trainmeet.id-1.meet-grant": id_api.MeetGrant,
    "trainmeet.id-1.reviewer-grant": id_api.ReviewerGrant,
    "trainmeet.id-1.problem": id_api.Problem,
    # TrainMeet CAD (#89): the module library.
    "trainmeet.cad-1.version": cad.CadVersion,
    "trainmeet.cad-1.session": cad.CadSession,
    "trainmeet.cad-1.account": cad.CadAccount,
    "trainmeet.cad-1.trial-login": cad.CadTrialLogin,
    "trainmeet.cad-1.problem": cad.CadProblem,
    "trainmeet.cad-1.library": cad.Library,
    "trainmeet.cad-1.module-list": cad.ModuleList,
    "trainmeet.cad-1.module": cad.Module,
    "trainmeet.cad-1.new-module": cad.NewModule,
    "trainmeet.cad-1.module-change": cad.ModuleChange,
    "trainmeet.cad-1.module-approval": cad.ModuleApproval,
    "trainmeet.cad-1.visibility-change": cad.VisibilityChange,
    "trainmeet.cad-1.module-share": cad.ModuleShare,
    "trainmeet.cad-1.module-event": cad.ModuleEvent,
    "trainmeet.cad-1.module-removed": cad.ModuleRemoved,
    "trainmeet.cad-1.profile-list": cad.ProfileList,
    "trainmeet.cad-1.gable-profile": cad.GableProfile,
    "trainmeet.cad-1.new-profile": cad.NewProfile,
    "trainmeet.cad-1.track-graph": cad.TrackGraph,
    "trainmeet.cad-1.assembly": cad.Assembly,
    # Anläggningar and Till TKL Studio (#89 del d2).
    "trainmeet.cad-1.assembly-brief": cad.AssemblyBrief,
    "trainmeet.cad-1.new-assembly": cad.NewAssembly,
    "trainmeet.cad-1.assembly-change": cad.AssemblyChange,
    "trainmeet.cad-1.assembly-removed": cad.AssemblyRemoved,
    "trainmeet.cad-1.export": cad.CadExport,
    "trainmeet.cad-1.owners-removed": cad.OwnersRemoved,
    "trainmeet.cad-1.removed-count": cad.RemovedCount,
    "trainmeet.cad-1.studio-sources": cad.StudioSources,
    "trainmeet.cad-1.studio-source": cad.StudioSource,
    "trainmeet.cad-1.studio-graph": cad.StudioGraph,
    "trainmeet.cad-1.station-use-ask": cad.StationUseAsk,
    # Ritningen and Lås mått (#89 del b).
    "trainmeet.cad-1.drawing-edit": cad.DrawingEdit,
    "trainmeet.cad-1.drawing-view": cad.DrawingView,
    "trainmeet.cad-1.check-item": cad.CheckItem,
    "trainmeet.cad-1.lock-ask": cad.LockAsk,
    "trainmeet.cad-1.lock-proposal": cad.LockProposal,
    "trainmeet.cad-1.smooth-ask": cad.SmoothAsk,
    "trainmeet.cad-1.smooth-result": cad.SmoothResult,
    "trainmeet.cad-1.photo-consent": cad.PhotoConsent,
    "trainmeet.cad-1.photo-start": cad.PhotoStart,
    "trainmeet.cad-1.photo-job": cad.PhotoJob,
    "trainmeet.cad-1.photo-read": cad.PhotoRead,
    "trainmeet.cad-1.photo-orientation": cad.PhotoOrientation,
    "trainmeet.cad-1.photo-answers": cad.PhotoAnswers,
    "trainmeet.cad-1.photo-closeup": cad.PhotoCloseup,
    "trainmeet.cad-1.photo-settings": cad.PhotoSettings,
    "trainmeet.cad-1.storage-use": cad.StorageUse,
    # Ladda upp ritning (part c4): Studio's drawing read by the image chain.
    "trainmeet.cad-1.drawing-start": cad.DrawingStart,
    "trainmeet.cad-1.drawing-job": cad.DrawingJob,
    "trainmeet.cad-1.drawing-read-ask": cad.DrawingReadAsk,
    "trainmeet.cad-1.drawing-answers": cad.DrawingAnswers,
    "trainmeet.cad-1.drawing-read": cad.DrawingRead,
    # Landskapet and Exportera (part d1).
    "trainmeet.cad-1.landscape": cad.Landscape,
    "trainmeet.cad-1.landscape-edit": cad.LandscapeEdit,
    "trainmeet.cad-1.landscape-make": cad.LandscapeMake,
    "trainmeet.cad-1.module-export": cad.ModuleExport,
    "trainmeet.cad-1.module-record": cad.ModuleRecord,
    "trainmeet.cad-1.portable-module": cad.PortableModule,
    # Mätbilden i TKL:s Foto (#89 del d4): CAD's measuring images to Studio, kept with the
    # station in TKL, and the station's choice to draw them under the tracks.
    "trainmeet.cad-1.studio-images": cad.StudioImages,
    "trainmeet.tkl-1.image-under": tkl.TklImageUnder,
    "trainmeet.tkl-1.image-under-choice": tkl.TklImageUnderChoice,
    # The meet's assembly to the Hub's import (#89 del d3, CAD-11, CAD-12).
    "trainmeet.cad-1.meet-assembly": cad.MeetAssembly,
    # CAD i mobilen (#90): Fota med mobilen's QR code and the phone's own session.
    "trainmeet.cad-1.mobile-start": cad.MobileStart,
    "trainmeet.cad-1.mobile-handoff": cad.MobileHandoff,
    "trainmeet.cad-1.mobile-exchange": cad.MobileExchange,
    "trainmeet.cad-1.mobile-flow": cad.MobileFlow,
    "trainmeet.cad-1.mobile-progress": cad.MobileProgress,
    "trainmeet.cad-1.anyrail-measures": cad.AnyRailMeasures,
    "trainmeet.cad-1.anyrail-settings": cad.AnyRailSettings,
    "trainmeet.cad-1.anyrail-start": cad.AnyRailStart,
    "trainmeet.cad-1.anyrail-import": cad.AnyRailImport,
    "trainmeet.cad-1.anyrail-create": cad.AnyRailCreate,
    "trainmeet.cad-1.anyrail-created": cad.AnyRailCreated,
    # Pi:ns stationer (STV-40): which stations this Pi runs, on one shared LocoNet.
    # The installation writes the file. There is no HTTP route yet.
    "trainmeet.tkl-1.pi-stations": pi_stations.PiStations,
    # Pi:ns fjärrställverk (FR46): off unless the installation names a remote area.
    # The installation writes the file. There is no HTTP route yet.
    "trainmeet.tkl-1.pi-remote": pi_remote.PiRemote,
}


def filename(stem: str) -> str:
    return stem + ".schema.json"


def payload_variants(
    schema: JsonSchemaValue,
    discriminator: str,
    field: str,
    models: dict[str, type[BaseModel]],
    *,
    other_values: bool = False,
) -> None:
    variants: list[JsonSchemaValue] = []
    definitions = schema.setdefault("$defs", {})
    for value, model in models.items():
        payload = model.model_json_schema()
        definitions.update(payload.pop("$defs", {}))
        definitions[model.__name__] = payload
        variants.append(
            {
                "properties": {
                    discriminator: {"const": value, "type": "string"},
                    field: {"$ref": f"#/$defs/{model.__name__}"},
                },
                "required": [discriminator, field],
            }
        )
    if other_values:
        variants.append({"properties": {discriminator: {"not": {"enum": list(models)}}}})
    schema["oneOf"] = variants


def model_schema(model: type[BaseModel]) -> JsonSchemaValue:
    schema = model.model_json_schema(mode="validation")
    if model is station.Command:
        payload_variants(
            schema, "action", "payload", {k.value: v for k, v in station.PAYLOADS.items()}
        )
    elif model is station.Reply:
        schema["oneOf"] = [
            {
                "properties": {
                    "status": {"const": "rejected"},
                    "reason": {"$ref": "#/$defs/Reason"},
                },
                "required": ["reason"],
            },
            {
                "properties": {
                    "status": {"enum": ["accepted", "duplicate"]},
                    "reason": {"type": "null"},
                }
            },
        ]
    elif model is drift.ClockControl:
        schema["oneOf"] = [
            {
                "properties": {"action": {"const": "speed"}, "speed": {"type": "number"}},
                "required": ["speed"],
            },
            {
                "properties": {"action": {"const": "jump"}, "time": {"type": "string"}},
                "required": ["time"],
            },
            {"properties": {"action": {"enum": ["start", "stop", "undo_jump"]}}},
        ]
    elif model is drift.DriftEvent:
        payload_variants(
            schema,
            "kind",
            "data",
            {k.value: v for k, v in drift.EVENT_PAYLOADS.items()},
            other_values=True,
        )
        schema["allOf"] = [
            {
                "if": {"properties": {"kind": {"const": "clearance.requested"}}},
                "then": {"properties": {"call": {"type": "string"}}, "required": ["call"]},
            }
        ]
    return schema


def render(stem: str, model: type[BaseModel]) -> str:
    schema = model_schema(model)
    schema = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": BASE_URL + filename(stem),
        "title": stem,
        **{key: value for key, value in schema.items() if key != "title"},
    }
    return json.dumps(schema, ensure_ascii=False, indent=2) + "\n"


def openapi_ref(stem: str) -> JsonSchemaValue:
    return {"$ref": f"#/components/schemas/{stem}"}


def components(stems: list[str]) -> dict[str, JsonSchemaValue]:
    """The contracts as OpenAPI components, with Pydantic's local names made distinct."""
    found: dict[str, JsonSchemaValue] = {}
    for stem in stems:
        schema = model_schema(CONTRACTS[stem])
        definitions = schema.pop("$defs", {})
        # Pydantic's definition names are local. Keep them distinct across contracts.
        for name, item in [
            (stem, schema),
            *((f"{stem}.{key}", value) for key, value in definitions.items()),
        ]:
            found[name] = json.loads(
                json.dumps(item).replace("#/$defs/", f"#/components/schemas/{stem}.")
            )
    return found


def openapi() -> str:
    """The Hub's HTTP API."""
    hub_components = components(
        [
            s
            for s in CONTRACTS
            if not s.startswith((CATALOG_PREFIX, ID_PREFIX, TKL_PREFIX, CAD_PREFIX))
            and s != STATION_MODEL
        ]
    )
    paths: dict[str, dict[str, JsonSchemaValue]] = {}

    def route(
        method: str,
        path: str,
        operation: str,
        response: str | None,
        request: str | None = None,
        *,
        bearer: bool = False,
        many: bool = False,
        stream: bool = False,
        driver_key: bool = False,
    ) -> None:
        """response None: the answer is 204, with no body. driver_key: Lokföraren's device key,
        in its cookie or in X-Driver-Key (trainmeet.driver/1)."""
        entry: JsonSchemaValue = {
            "operationId": operation,
            "responses": {"204": {"description": "No Content"}},
        }
        if response is not None:
            body = openapi_ref(response)
            if many:
                body = {"type": "array", "items": body}
            if stream:
                body = {"type": "string", "x-event-schema": body}
            media = "text/event-stream" if stream else "application/json"
            entry["responses"] = {
                "200": {"description": "OK", "content": {media: {"schema": body}}}
            }
        if request:
            entry["requestBody"] = {
                "required": True,
                "content": {"application/json": {"schema": openapi_ref(request)}},
            }
        if bearer:
            entry["security"] = [{"clientKey": []}]
        if driver_key:
            entry["security"] = [{"driverKey": []}, {"driverCookie": []}]
        params = [
            {"name": part[1:-1], "in": "path", "required": True, "schema": {"type": "string"}}
            for part in path.split("/")
            if part.startswith("{")
        ]
        if path.endswith("/log"):
            params.extend(
                {"name": name, "in": "query", "schema": {"type": "string"}}
                for name in (
                    ("place", "train", "number")
                    if path == "/api/drift/1/log"
                    else ("place", "train")
                )
            )
        if path == "/api/drift/1/archives/{key}":
            params.extend(
                {"name": name, "in": "query", "schema": {"type": "string"}}
                for name in ("place", "number")
            )
        if path in {
            "/api/hub/clock-source",
            "/api/hub/tellurian",
            "/api/hub/tellurian/log",
            "/api/drift/1/clock",
            "/api/drift/1/day",
            "/api/drift/1/changes",
            "/api/drift/1/changes/{change_id}/drop",
            "/api/drift/1/changes/{change_id}/force",
            "/api/drift/1/unlock",
            "/api/drift/1/takeover",
            "/api/drift/1/day/settings",
            "/api/drift/1/phones",
            "/api/drift/1/automation",
            "/api/drift/1/automation/place",
        }:
            params.append(
                {
                    "name": "X-TrainMeet-Run",
                    "in": "header",
                    "schema": {"type": "string"},
                    "description": "Körningsmarkör från Nu (run_key). Valfri för äldre klienter.",
                }
            )
            entry["responses"]["412"] = {
                "description": "Körningen har ändrats. Läs Nu och välj på nytt."
            }
        if path == "/api/drift/1/switch/{version}":
            params.append(
                {
                    "name": "drop",
                    "in": "query",
                    "schema": {"type": "array", "items": {"type": "string"}},
                    "description": "En gång för varje driftändring som ska släppas vid bytet.",
                }
            )
        if path in {"/api/drift/1/switch", "/api/drift/1/switch/force"}:
            entry["responses"]["409"] = {
                "description": "Bytet gick inte att utföra. Granska läget och valen på nytt."
            }
        if path == "/api/drift/1/package":
            entry["responses"]["200"]["headers"] = {
                "X-TrainMeet-Revision": {
                    "schema": {"type": "string"},
                    "description": "Banans revision. Jämför med switch_revision i Nu "
                    "innan banan och tågen visas tillsammans.",
                },
            }
        if path in {"/api/drift/1/log", "/api/drift/1/refusals"}:
            params.append(
                {
                    "name": "cursor",
                    "in": "query",
                    "schema": {"type": "string"},
                    "description": "Senaste X-TrainMeet-Cursor för samma lista och urval. "
                    "Utelämna för hela listan.",
                }
            )
            entry["responses"]["200"]["headers"] = {
                name: {"schema": {"type": "string"}, "description": meaning}
                for name, meaning in {
                    "X-TrainMeet-Run": "Körningsmarkör. Listor från olika körningar "
                    "får inte blandas.",
                    "X-TrainMeet-Cursor": "Ny läsposition, även om filtret inte gav någon träff.",
                    "X-TrainMeet-After": "Bara nya rader, nyast först, om värdet är skickad "
                    "position. Saknas vid hel ersättningslista.",
                }.items()
            }
        if params:
            entry["parameters"] = params
        paths.setdefault(path, {})[method] = entry

    s = "trainmeet.station-1."
    d = "trainmeet.drift-1."
    t = "trainmeet.terminal16."
    w = "trainmeet.terminal-web-1."
    route(
        "post",
        "/api/station/1/connect",
        "connectStation",
        s + "connect-reply",
        s + "connect-request",
    )
    route("get", "/api/station/1/connect/{client}", "stationApproval", s + "connect-reply")
    route("get", "/api/station/1/places/{place}", "stationSnapshot", s + "snapshot", bearer=True)
    route(
        "post", "/api/station/1/commands", "stationCommand", s + "reply", s + "command", bearer=True
    )
    route(
        "get",
        "/api/station/1/places/{place}/events",
        "stationEvents",
        s + "event",
        bearer=True,
        stream=True,
    )
    route(
        "post",
        "/api/station/1/places/{place}/exits",
        "stationExit",
        s + "snapshot",
        s + "exit-answer",
        bearer=True,
    )
    route(
        "post",
        "/api/station/1/places/{place}/tracks",
        "stationTrack",
        s + "snapshot",
        s + "track-answer",
        bearer=True,
    )
    route(
        "put",
        "/api/station/1/places/{place}/track-display",
        "stationTrackDisplay",
        s + "snapshot",
        s + "track-display-change",
        bearer=True,
    )
    route("put", "/api/station/1/push", "stationPush", None, s + "push-token", bearer=True)
    route("delete", "/api/station/1/push", "stationPushOff", None, bearer=True)
    route("post", "/api/terminal/session", "terminalLogin", w + "session", w + "login")
    route("get", "/api/terminal/frame", "terminalFrame", t + "frame", bearer=True)
    route("post", "/api/terminal/keys", "terminalKey", t + "ack", t + "key-press", bearer=True)
    route("get", "/api/terminal/events", "terminalEvents", t + "frame", bearer=True, stream=True)
    route("post", "/api/drift/1/start", "startMeet", d + "event", d + "start", bearer=True)
    started = paths["/api/drift/1/start"]["post"]["responses"]
    started["201"] = started.pop("200")
    started["412"] = {"description": "Körningen är ändrad. Läs Nu och välj på nytt."}
    started["422"] = {"description": "Ogiltig startbegäran."}
    route("post", "/api/drift/1/takeover", "takeOver", d + "event", d + "take-over", bearer=True)
    route("post", "/api/drift/1/clock", "driftClock", d + "event", d + "clock", bearer=True)
    route("post", "/api/drift/1/day", "newDay", d + "event", d + "new-day", bearer=True)
    route(
        "post",
        "/api/drift/1/day/settings",
        "daySettings",
        d + "day",
        d + "day-settings",
        bearer=True,
    )
    route("get", "/api/drift/1/phones", "driftPhones", d + "phone", bearer=True, many=True)
    route("post", "/api/drift/1/changes", "makeChange", d + "event", d + "make-change", bearer=True)
    route("post", "/api/drift/1/changes/{change_id}/drop", "dropChange", d + "event", bearer=True)
    route("post", "/api/drift/1/changes/{change_id}/force", "forceChange", d + "event", bearer=True)
    route("get", "/api/drift/1/package", "driftPackage", "trainmeet.meet-1")
    route(
        "get", "/api/drift/1/switch/{version}", "switchPreview", d + "switch-preview", bearer=True
    )
    route("post", "/api/drift/1/switch", "switchVersion", d + "event", d + "switch", bearer=True)
    route(
        "post",
        "/api/drift/1/switch/force",
        "forceSwitch",
        d + "event",
        d + "switch-check",
        bearer=True,
    )
    route(
        "post",
        "/api/drift/1/switch/call-off",
        "callOffSwitch",
        d + "event",
        d + "switch-check",
        bearer=True,
    )
    route("post", "/api/drift/1/unlock", "unlockDrift", d + "event", bearer=True)
    route(
        "post",
        "/api/drift/1/phones",
        "changePhone",
        d + "phone",
        d + "phone",
        bearer=True,
        many=True,
    )
    route("get", "/api/drift/1/clients", "driftClients", d + "client", bearer=True, many=True)
    for action in ("approve", "refuse", "revoke", "assign"):
        route(
            "post",
            f"/api/drift/1/clients/{action}",
            f"{action}Client",
            d + "client",
            d + action,
            bearer=True,
        )
    route(
        "post",
        "/api/drift/1/clients/exit",
        "coupleExit",
        d + "client",
        d + "couple-exit",
        bearer=True,
    )
    route(
        "post",
        "/api/drift/1/clients/track",
        "coupleTrack",
        d + "client",
        d + "couple-track",
        bearer=True,
    )
    route("get", "/api/drift/1/now", "driftNow", d + "now")
    route("get", "/api/drift/1/connect", "driftJoining", d + "joining", bearer=True)
    route("get", "/api/drift/1/log", "driftLog", d + "event", bearer=True, many=True)
    route("get", "/api/drift/1/refusals", "driftRefusals", d + "refusal", bearer=True, many=True)
    route(
        "get", "/api/drift/1/archives", "driftArchives", d + "archived-run", bearer=True, many=True
    )
    route("get", "/api/drift/1/archives/{key}", "driftArchive", d + "archived-log", bearer=True)
    route("get", "/api/drift/1/automation", "driftAutomation", d + "automation", bearer=True)
    route(
        "post",
        "/api/drift/1/automation",
        "driftAutomationSettings",
        d + "automation",
        d + "automation-settings",
        bearer=True,
    )
    route(
        "post",
        "/api/drift/1/automation/place",
        "driftAutomationPlace",
        d + "automation",
        d + "automation-place",
        bearer=True,
    )
    route("get", "/api/drift/1/events", "driftEvents", d + "event", bearer=True, stream=True)
    # Förarnas API (trainmeet.driver/1): Lokföraren, and Förare in Drift (TRAFIK-33).
    f = "trainmeet.driver-1."
    dr = "/api/drift/1/drivers"
    route("post", dr + "/join", "driverJoin", f + "session", f + "join")
    route("get", dr + "/id-profile", "myDriverCard", f + "id-profile", bearer=True)
    route(
        "post",
        dr + "/id-profile",
        "keepDriverCard",
        f + "id-profile",
        f + "keep-profile",
        driver_key=True,
    )
    route("get", dr + "/me", "driverMe", f + "me", driver_key=True)
    route("post", dr + "/me", "driverProfile", f + "me", f + "profile", driver_key=True)
    route("post", dr + "/me/photo", "driverPhoto", f + "me", driver_key=True)
    paths[dr + "/me/photo"]["post"]["requestBody"] = {
        "required": True,
        "content": {
            kind: {"schema": {"type": "string", "format": "binary"}}
            for kind in ("image/png", "image/jpeg", "image/webp")
        },
    }
    route("post", dr + "/me/photo/remove", "driverPhotoRemove", f + "me", driver_key=True)
    route("get", dr + "/services", "driverServices", f + "services", driver_key=True)
    paths[dr + "/services"]["get"]["parameters"] = [
        {"name": "q", "in": "query", "schema": {"type": "string"}}
    ]
    route("post", dr + "/claim", "driverClaim", f + "me", d + "service", driver_key=True)
    route("post", dr + "/release", "driverRelease", f + "me", driver_key=True)
    route("get", dr + "/korplan", "driverKorplan", f + "korplan", driver_key=True)
    route("post", dr + "/checkin", "driverCheckIn", f + "me", f + "check-in", driver_key=True)
    route("post", dr + "/framme", "driverFramme", f + "me", f + "framme", driver_key=True)
    route(
        "post",
        dr + "/messages",
        "driverMessage",
        f + "message",
        f + "message-send",
        driver_key=True,
    )
    route("get", dr + "/clock", "driverClock", f + "clock")
    route("get", dr + "/trains", "driverTrains", f + "train-position", many=True)
    route("get", dr + "/list", "driverList", f + "presence", many=True)
    route("get", dr + "/map", "driverMap", f + "map")
    route("get", dr + "/wait", "driverWait", f + "wait")
    paths[dr + "/wait"]["get"]["parameters"] = [
        {"name": "after", "in": "query", "required": True, "schema": {"type": "integer"}},
        {"name": "seconds", "in": "query", "schema": {"type": "number"}},
    ]
    route("get", dr + "/instructions", "driverInstructions", f + "instructions")
    route("post", dr + "/leave", "driverLeave", None, driver_key=True)
    # Efter pappret (LOK-13, LOK-29, LOK-33): the price first, then the photos as a form.
    route("get", dr + "/paper/price", "paperPrice", f + "paper-price", driver_key=True)
    paths[dr + "/paper/price"]["get"]["parameters"] = [
        {"name": "pages", "in": "query", "required": True, "schema": {"type": "integer"}}
    ]
    route("post", dr + "/paper", "readPaper", f + "paper", driver_key=True)
    paths[dr + "/paper"]["post"]["requestBody"] = {
        "required": True,
        "content": {
            "multipart/form-data": {
                "schema": {
                    "type": "object",
                    "properties": {
                        "pages": {
                            "type": "array",
                            "minItems": 1,
                            "maxItems": 4,
                            "items": {"type": "string", "format": "binary"},
                        }
                    },
                    "required": ["pages"],
                }
            }
        },
    }
    paths[dr + "/paper"]["post"]["parameters"] = [
        {"name": "price", "in": "query", "schema": {"type": "integer"}}
    ]
    route("get", dr + "/overview", "driverOverview", f + "overview", bearer=True)
    route("post", dr + "/hand-out", "handOutService", f + "overview", f + "hand-out", bearer=True)
    route(
        "post", dr + "/take-back", "takeBackService", f + "overview", f + "take-back", bearer=True
    )
    route(
        "post",
        dr + "/settings",
        "driverSettings",
        f + "overview",
        d + "driver-settings",
        bearer=True,
    )
    route("post", dr + "/alarms/clear", "clearAlarm", f + "overview", d + "service", bearer=True)
    route("get", dr + "/connect", "driverJoining", d + "joining", bearer=True)
    route(
        "post",
        dr + "/paper/{paper}/approve",
        "approvePaper",
        f + "overview",
        f + "paper-approve",
        bearer=True,
    )
    route(
        "post",
        dr + "/paper/{paper}/reject",
        "rejectPaper",
        f + "overview",
        f + "paper-reject",
        bearer=True,
    )
    # Provbanan: one run per browser, in a cookie of its own (H51).
    pv = "/api/provbanan"
    route("get", pv, "preview", d + "preview")
    route("post", pv + "/start", "previewStart", d + "preview", d + "start")
    route("post", pv + "/clock", "previewClock", d + "preview", d + "clock")
    route("post", pv + "/command", "previewCommand", d + "preview", s + "command")
    route("get", pv + "/clients", "previewClients", d + "preview-clients")
    for action in ("approve", "refuse", "revoke", "assign"):
        route(
            "post",
            f"{pv}/clients/{action}",
            f"{action}PreviewClient",
            d + "preview-clients",
            d + action,
        )
    route(
        "post",
        pv + "/clients/exit",
        "coupleExitPreview",
        d + "preview-clients",
        d + "couple-exit",
    )
    route(
        "post",
        pv + "/clients/track",
        "coupleTrackPreview",
        d + "preview-clients",
        d + "couple-track",
    )
    v = "trainmeet.screen-1."
    route("post", "/api/screen/session", "screenLogin", v + "session", v + "login")
    route("post", "/api/screen/output", "screenOutput", v + "session", v + "output")
    route("get", "/api/screen/picture", "screenPicture", v + "picture", bearer=True)
    paths["/api/screen/picture"]["get"]["responses"]["200"]["headers"] = {
        "X-TrainMeet-Events": {
            "schema": {"type": "string"},
            "description": "1 om skärmen kan följa samma bild på /api/screen/events.",
        },
    }
    route("get", "/api/screen/events", "screenEvents", v + "picture", bearer=True, stream=True)
    route("get", "/api/screen/package", "screenPackage", "trainmeet.meet-1", bearer=True)
    paths["/api/screen/package"]["get"]["responses"]["200"]["headers"] = {
        "X-TrainMeet-Package": {
            "schema": {"type": "string"},
            "description": "Rita bara om nyckeln stämmer med package i skärmbilden.",
        }
    }
    route("get", "/api/screen/clock", "screenClock", v + "clock-face", bearer=True)
    route("get", "/api/screen/clock/{face}/{layer}", "screenClockLayer", None, bearer=True)
    paths["/api/screen/clock/{face}/{layer}"]["get"]["responses"] = {
        "200": {
            "description": "Ett lager i urtavlan, som bild",
            "headers": {
                "X-TrainMeet-Clock": {
                    "schema": {"type": "string", "pattern": "^[0-9a-f]{64}$"},
                    "description": "Klockpaketets sha256, samma för alla lager.",
                },
            },
            "content": {
                "image/svg+xml": {"schema": {"type": "string", "format": "binary"}},
                "image/png": {"schema": {"type": "string", "format": "binary"}},
            },
        }
    }
    route("post", "/api/drift/1/clients/view", "showView", d + "client", v + "show", bearer=True)
    h = "trainmeet.hub-1."
    route("get", "/api/hub", "hubInfo", h + "info")
    route("get", "/api/version", "hubVersion", h + "version")
    route("post", "/api/hub/setup", "hubSetUp", h + "session", h + "setup")
    route("post", "/api/hub/login", "hubLogIn", h + "session", h + "login")
    route("post", "/api/hub/login/code", "hubCodeLogIn", h + "session", h + "code-login")
    route("post", "/api/hub/logout", "hubLogOut", h + "logged-out")
    route(
        "post",
        "/api/drift/1/codes",
        "giveOneTimeCode",
        h + "one-time-code",
        h + "one-time-code-request",
        bearer=True,
    )
    route("get", "/api/drift/1/codes", "givenCodes", h + "given-code", bearer=True, many=True)
    route("get", "/api/drift/1/let-in", "letIn", h + "let-in", bearer=True, many=True)
    route("post", "/api/drift/1/let-in/{person}/remove", "takeAwayLetIn", None, bearer=True)
    route("post", "/api/hub/name", "renameHub", h + "info", h + "rename", bearer=True)
    route("post", "/api/hub/language", "setHubLanguage", h + "info", h + "language", bearer=True)
    route("post", "/api/hub/pin", "changePin", None, h + "pin-change", bearer=True)
    route("get", "/api/hub/wifi", "piWifi", h + "wifi-status", bearer=True)
    route("get", "/api/hub/update", "hubUpdate", h + "update-status", bearer=True)
    route("post", "/api/hub/update", "startHubUpdate", h + "update-status", bearer=True)
    route("get", "/api/hub/tellurian", "tellurian", h + "tellurian", bearer=True)
    route(
        "post",
        "/api/hub/tellurian",
        "setTellurian",
        h + "tellurian",
        h + "tellurian-change",
        bearer=True,
    )
    route("get", "/api/hub/tellurian/log", "tellurianLog", d + "tellurian-log", many=True)
    route("get", "/api/hub/clock-source", "clockSource", h + "clock-source", bearer=True)
    route(
        "post",
        "/api/hub/clock-source",
        "setClockSource",
        h + "clock-source",
        h + "clock-source-change",
        bearer=True,
    )
    route("get", "/api/hub/meet-wifi", "meetWifi", h + "meet-wifi", bearer=True)
    route(
        "put",
        "/api/hub/meet-wifi",
        "setMeetWifi",
        h + "meet-wifi",
        h + "meet-wifi-change",
        bearer=True,
    )
    route("get", "/api/deltagare", "participant", h + "participant")
    wifi = "/api/hub/wifi/"
    route(
        "post",
        wifi + "save",
        "savePiWifi",
        h + "wifi-status",
        h + "wifi-profile-change",
        bearer=True,
    )
    route(
        "post", wifi + "{action}", "piWifiAction", h + "wifi-status", h + "wifi-action", bearer=True
    )
    route("get", "/api/hub/ai", "hubAiService", h + "ai-service", bearer=True)
    route(
        "post", "/api/hub/ai", "connectAi", h + "ai-service", h + "ai-service-change", bearer=True
    )
    y = "trainmeet.sync-1."
    st = "/api/sync/1/stations/{station}/versions"
    pl = "/api/sync/1/meets/{meet}/id-login"
    route("post", pl, "piLoginStart", y + "pi-login-started", y + "pi-login-start", bearer=True)
    route("get", pl + "/{attempt}", "piTicket", y + "pi-ticket", bearer=True)
    route("post", "/api/hub/id/again", "hubLogInAgain", h + "session")
    route("post", st, "saveStation", y + "station-version-info", y + "station-package", bearer=True)
    route("get", st, "stationVersions", y + "station-versions", bearer=True)
    route("get", st + "/{number}", "stationPackage", y + "station-package", bearer=True)
    # TKL i molnet (#88, TKL5): Dina stationer, and the meets the account may join, each with
    # the way there, directly or through the relay (TKLMOLN-03).
    route("get", "/api/sync/1/stations", "ownedStations", y + "station-list", bearer=True)
    route("get", "/api/sync/1/relay/meets", "relayMeets", y + "relay-meets", bearer=True)
    p = "trainmeet.planning-1."
    m = "/api/planering/1/meets"
    route("get", m, "planningMeets", p + "meet-summary", many=True)
    route("post", m, "newMeet", p + "draft", p + "new-meet", bearer=True)
    route("get", m + "/{meet}", "planningDraft", p + "draft")
    route("post", m + "/{meet}/changes", "changeDraft", p + "draft", p + "changes", bearer=True)
    route(
        "post", m + "/{meet}/sections", "addSections", p + "draft", p + "add-sections", bearer=True
    )
    route("post", m + "/{meet}/answers", "answerQuestion", p + "draft", p + "answer", bearer=True)
    stations = m + "/{meet}/station-proposals"
    route("get", stations, "stationProposals", p + "station-proposal", many=True)
    route(
        "post",
        stations + "/{proposal}/take",
        "takeStationProposal",
        p + "draft",
        p + "reviewed-draft",
        bearer=True,
    )
    route(
        "post",
        stations + "/{proposal}/reject",
        "rejectStationProposal",
        p + "station-proposal",
        p + "reviewed-draft",
        bearer=True,
    )
    route("get", m + "/{meet}/proposals", "planningProposals", p + "proposal", many=True)
    route(
        "post",
        m + "/{meet}/proposals/{proposal}/take",
        "takeProposal",
        p + "draft",
        p + "reviewed-draft",
        bearer=True,
    )
    route(
        "post",
        m + "/{meet}/proposals/{proposal}/reject",
        "rejectProposal",
        p + "proposal",
        p + "reviewed-draft",
        bearer=True,
    )
    route("get", m + "/{meet}/check", "planningCheck", p + "check")
    route("get", m + "/{meet}/picture", "planningTrackPicture", p + "track-picture")
    route(
        "post",
        m + "/{meet}/double-track/{section}",
        "answerDoubleTrack",
        p + "draft",
        p + "double-track-answer",
        bearer=True,
    )
    route(
        "post",
        m + "/{meet}/deviations/{deviation}/let-stand",
        "letStand",
        p + "draft",
        p + "let-stand",
        bearer=True,
    )
    route(
        "post",
        m + "/{meet}/deviations/{deviation}/take-back",
        "takeBack",
        p + "draft",
        p + "let-stand",
        bearer=True,
    )
    route("get", m + "/{meet}/versions", "planningVersions", p + "published-version", many=True)
    route(
        "post",
        m + "/{meet}/versions",
        "publish",
        p + "published-version",
        p + "publication",
        bearer=True,
    )
    route(
        "post",
        m + "/{meet}/versions/{number}/withdraw",
        "withdrawVersion",
        p + "version",
        bearer=True,
    )
    route("get", m + "/{meet}/versions/{number}", "planningVersion", "trainmeet.meet-1")
    route(
        "get",
        m + "/{meet}/versions/{number}/comparison",
        "compareVersion",
        p + "version-comparison",
    )
    # Lägg till underlag: the file's own bytes, its name in the address.
    route("post", m + "/{meet}/sources", "addSource", p + "import-preview", bearer=True)
    route(
        "post",
        m + "/{meet}/sources/{source}/apply",
        "applySource",
        p + "draft",
        p + "source-review",
        bearer=True,
    )
    # Anläggning från CAD (#89 del d3, CAD-11): the planner's assemblies, and one read as a source.
    route("get", m + "/{meet}/cad", "cadAssemblies", p + "cad-assemblies", bearer=True)
    route("post", m + "/{meet}/cad/{assembly}", "addCadAssembly", p + "import-preview", bearer=True)
    # Förarna (PLAN-40, LOK-33): who pays when a driver's paper is read.
    route("get", m + "/{meet}/paper-reading", "paperReading", f + "paper-reading")
    route(
        "post",
        m + "/{meet}/paper-reading",
        "choosePaperReading",
        f + "paper-reading",
        f + "paper-reading-change",
        bearer=True,
    )
    # Förarna (PLAN-40): the general instructions as PDF, kept beside the package.
    route("post", m + "/{meet}/instructions.pdf", "instructionsPdf", p + "draft", bearer=True)
    original = m + "/{meet}/duties/{duty}/original.pdf"
    mine = dr + "/original.pdf"
    route("post", original, "setDutyOriginal", p + "draft", bearer=True)
    paths[original]["post"]["responses"].update(
        {
            "409": {"description": "Träffens hem har ändrats. Läs in träffen igen."},
            "412": {"description": "Utkastet har ändrats. Granska tjänsten igen."},
        }
    )
    route("get", original, "draftDutyOriginal", None, bearer=True)
    route("get", mine, "driverOriginal", None, driver_key=True)
    pdf_content = {"application/pdf": {"schema": {"type": "string", "format": "binary"}}}
    for path in (original, mine):
        paths[path]["get"]["responses"] = {
            "200": {"description": "Köruppdragets original", "content": pdf_content}
        }
    paths[mine]["get"]["parameters"] = [
        {"name": "assignment", "in": "query", "required": True, "schema": {"type": "string"}}
    ]
    paths[original]["post"]["parameters"].extend(
        [
            {
                "name": "revision",
                "in": "query",
                "required": True,
                "schema": {"type": "integer", "minimum": 0},
            },
            {"name": "remove", "in": "query", "schema": {"type": "boolean", "default": False}},
        ]
    )
    paths[original]["post"]["requestBody"] = {
        "description": "Tjänstens egna sidor som PDF. Utelämna filen vid borttagning.",
        "content": pdf_content,
    }
    # Egna urtavlor (F13, ärende 64): check saves nothing; the upload keeps the approved packs.
    route(
        "post",
        m + "/{meet}/clock-faces/check",
        "checkClockFaces",
        p + "clock-check",
        bearer=True,
    )
    route("post", m + "/{meet}/clock-faces", "uploadClockFaces", p + "draft", bearer=True)
    route("get", m + "/{meet}/clock-faces", "clockFaces", p + "clock-stamps")
    route(
        "post",
        m + "/{meet}/clock-faces/remove",
        "removeClockFace",
        p + "draft",
        p + "clock-remove",
        bearer=True,
    )
    route(
        "post",
        m + "/{meet}/clock-style",
        "chooseClockStyle",
        p + "draft",
        p + "clock-style",
        bearer=True,
    )
    paths[m + "/{meet}/instructions.pdf"]["post"]["parameters"] += [
        {"name": "name", "in": "query", "required": False, "schema": {"type": "string"}},
        {
            "name": "revision",
            "in": "query",
            "required": True,
            "schema": {"type": "integer", "minimum": 0},
        },
    ]
    paths[m + "/{meet}/instructions.pdf"]["post"]["requestBody"] = {
        "required": True,
        "content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}},
    }
    paths[m + "/{meet}/versions"]["get"]["parameters"] += [
        {"name": "report", "in": "query", "required": False, "schema": {"type": "boolean"}}
    ]
    published = paths[m + "/{meet}/versions"]["post"]["responses"]
    published["201"] = published.pop("200")
    for action in (
        "answers",
        "instructions.pdf",
        "versions",
        "clock-style",
        "clock-faces",
        "clock-faces/remove",
    ):
        responses = paths[m + "/{meet}/" + action]["post"]["responses"]
        responses["412"] = {"description": "Utkastet är ändrat. Läs in det för ny granskning."}
        responses["422"] = {"description": "Revisionen saknas eller begäran är ogiltig."}
    for clock_path in (m + "/{meet}/clock-faces/check", m + "/{meet}/clock-faces"):
        paths[clock_path]["post"]["requestBody"] = {
            "required": True,
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            },
        }
        paths[clock_path]["post"]["parameters"].append(
            {"name": "name", "in": "query", "required": False, "schema": {"type": "string"}}
        )
    paths[m + "/{meet}/clock-faces"]["post"]["parameters"] += [
        {
            "name": "revision",
            "in": "query",
            "required": True,
            "schema": {"type": "integer", "minimum": 0},
        },
        {
            "name": "fingerprint",
            "in": "query",
            "required": True,
            "schema": {"type": "string", "pattern": "^[0-9a-f]{64}$"},
        },
        {"name": "rights", "in": "query", "required": True, "schema": {"type": "boolean"}},
        {
            "name": "approved",
            "in": "query",
            "required": True,
            "schema": {"type": "array", "items": {"type": "string"}},
        },
    ]
    upload = paths[m + "/{meet}/sources"]["post"]
    upload["requestBody"] = {
        "required": True,
        "content": {"application/octet-stream": {"schema": {"type": "string", "format": "binary"}}},
    }
    upload["parameters"].append(
        {"name": "name", "in": "query", "required": True, "schema": {"type": "string"}}
    )
    for action in ("transcribe", "quote_for"):
        upload["parameters"].append(
            {
                "name": action,
                "in": "query",
                "schema": {"type": "string", "enum": ["lists", "picture", "graph"]},
            }
        )
    upload["parameters"].extend(
        [
            {
                "name": "ai",
                "in": "query",
                "schema": {"type": "string", "enum": ["own", "trainmeet"]},
            },
            {
                "name": "rewrite",
                "in": "query",
                "description": "Sidor att skriva av på nytt, räknat från 1.",
                "schema": {"type": "array", "items": {"type": "integer", "minimum": 1}},
            },
            {"name": "X-TrainMeet-Quote", "in": "header", "schema": {"type": "string"}},
        ]
    )
    upload["responses"]["202"] = {
        "description": "Förhandsbesked före avskrift. Ingen ny avskrift har beställts.",
        "headers": {
            name: {"schema": {"type": "string"}}
            for name in (
                "X-TrainMeet-Quote",
                "X-TrainMeet-Quote-For",
                "X-TrainMeet-Page-Count",
                "X-TrainMeet-Expired",
            )
        },
        "content": {
            "application/json": {
                "schema": {"$ref": "#/components/schemas/trainmeet.planning-1.ai-pages"}
            }
        },
    }
    return (
        json.dumps(
            {
                "openapi": "3.1.0",
                "info": {"title": "TrainMeet Hub · kontrakten", "version": "1"},
                "paths": paths,
                "components": {
                    "schemas": hub_components,
                    "securitySchemes": {
                        "clientKey": {"type": "http", "scheme": "bearer"},
                        "driverKey": {"type": "apiKey", "in": "header", "name": "X-Driver-Key"},
                        "driverCookie": {
                            "type": "apiKey",
                            "in": "cookie",
                            "name": "trainmeet_forare",
                        },
                    },
                },
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n"
    )


def catalog_openapi() -> str:
    """TrainMeet Catalog's HTTP API (CAT-36). The session is a cookie set by the login."""
    paths: dict[str, dict[str, JsonSchemaValue]] = {}
    c = "trainmeet.catalog-1."

    def route(
        method: str,
        path: str,
        operation: str,
        response: str,
        request: str | None = None,
        *,
        many: bool = False,
        created: bool = False,
        query: tuple[tuple[str, JsonSchemaValue], ...] = (),
        problems: tuple[int, ...] = (),
    ) -> None:
        body = openapi_ref(c + response)
        if many:
            body = {"type": "array", "items": body}
        answer = {"description": "OK", "content": {"application/json": {"schema": body}}}
        entry: JsonSchemaValue = {
            "operationId": operation,
            "responses": {"201" if created else "200": answer},
        }
        for code in problems:
            entry["responses"][str(code)] = {
                "description": "Catalog säger nej",
                "content": {"application/json": {"schema": openapi_ref(c + "problem")}},
            }
        if request:
            entry["requestBody"] = {
                "required": True,
                "content": {"application/json": {"schema": openapi_ref(c + request)}},
            }
        params = [
            {"name": part[1:-1], "in": "path", "required": True, "schema": {"type": "string"}}
            for part in path.split("/")
            if part.startswith("{")
        ]
        params += [{"name": name, "in": "query", "schema": schema} for name, schema in query]
        if params:
            entry["parameters"] = params
        paths.setdefault(path, {})[method] = entry

    route("get", "/api/version", "catalogVersion", "version")
    route("get", "/api/catalog/1/session", "catalogSession", "session")
    route("delete", "/api/catalog/1/session", "catalogLogOut", "session")
    route("get", "/api/catalog/1/trial/accounts", "trialAccounts", "account", many=True)
    route("post", "/api/catalog/1/trial/login", "trialLogIn", "session", "trial-login")
    route("get", "/api/catalog/1/fleets", "fleets", "fleet-choice", many=True, problems=(401, 503))
    # Only TrainMeet ID's own API calls these, with a token for its client (KONTO-31, CAT-193).
    route(
        "get",
        "/api/catalog/1/id/export",
        "exportForId",
        "catalog-export",
        query=(("person", {"type": "string", "format": "uuid"}),),
        problems=(401, 403, 404),
    )
    route(
        "post",
        "/api/catalog/1/id/removed",
        "removedById",
        "removed-count",
        "owners-removed",
        problems=(401, 403, 404, 422),
    )

    def redirect(path: str, operation: str, summary: str, query: tuple[str, ...]) -> None:
        """An address the browser opens itself; the answer sends it on (#66)."""
        paths.setdefault(path, {})["get"] = {
            "operationId": operation,
            "summary": summary,
            "parameters": [
                {"name": name, "in": "query", "schema": {"type": "string"}} for name in query
            ],
            "responses": {"303": {"description": "Vidare, med Location."}},
        }

    redirect(
        "/api/catalog/1/id/login",
        "idLogIn",
        "Till TrainMeet ID för att logga in. next är sidan att komma tillbaka till, lang sv/en.",
        ("next", "lang"),
    )
    redirect(
        "/api/catalog/1/id/callback",
        "idCallback",
        "Tillbaka från TrainMeet ID: sessionen startar och webbläsaren går till next, "
        "eller till /logga-in?inloggning=fel.",
        ("code", "state", "error"),
    )
    v = "/api/catalog/1/vehicles"
    text: JsonSchemaValue = {"type": "string"}
    kinds: JsonSchemaValue = {"type": "array", "items": {"type": "string"}}
    write = (401, 404, 409, 422)
    route(
        "get",
        v,
        "vehicles",
        "vehicle-list",
        query=(
            ("q", text),
            ("kind", kinds),
            ("scale", text),
            ("state", text),
            ("place", text),
            ("tagged", {"type": "boolean"}),
        ),
        problems=(401, 422),
    )
    route("post", v, "addVehicle", "vehicle", "new-vehicle", created=True, problems=write)
    route("post", v + "/move", "moveVehicles", "vehicle-list", "move", problems=write)
    route("get", v + "/{vehicle}", "vehicle", "vehicle", problems=(401, 404))
    route("put", v + "/{vehicle}", "changeVehicle", "vehicle", "vehicle-change", problems=write)
    route(
        "delete",
        v + "/{vehicle}",
        "removeVehicle",
        "removed",
        query=(("version", {"type": "integer"}),),
        problems=write,
    )
    route("post", v + "/{vehicle}/lend", "lendVehicle", "vehicle", "lend", problems=write)
    route("post", v + "/{vehicle}/return", "returnVehicle", "vehicle", "return", problems=write)
    route(
        "post",
        v + "/{vehicle}/transfer",
        "offerTransfer",
        "transfer-state",
        "transfer-request",
        problems=write,
    )
    route(
        "get",
        v + "/{vehicle}/transfer",
        "vehicleTransfer",
        "transfer-state",
        problems=(401, 403, 404),
    )
    route(
        "delete",
        v + "/{vehicle}/transfer",
        "cancelTransfer",
        "removed",
        query=(("version", {"type": "integer"}),),
        problems=write,
    )
    route(
        "get",
        "/api/catalog/1/transfers",
        "transfers",
        "transfer-offer",
        many=True,
        problems=(401,),
    )
    route(
        "post",
        "/api/catalog/1/transfers/{offer}/accept",
        "acceptTransfer",
        "vehicle",
        problems=(401, 404, 422),
    )
    route(
        "post",
        "/api/catalog/1/transfers/{offer}/decline",
        "declineTransfer",
        "removed",
        problems=(401, 404),
    )
    route("get", v + "/{vehicle}/events", "vehicleEvents", "vehicle-event", many=True)
    p = "/api/catalog/1/places"
    route("get", p, "places", "place", many=True, problems=(401,))
    route("post", p, "addPlace", "place", "place-name", created=True, problems=write)
    route("put", p + "/{place}", "renamePlace", "place", "place-name", problems=write)
    route("delete", p + "/{place}", "removePlace", "removed", problems=write)
    t = "/api/catalog/1/tags"
    route("post", t + "/simulated", "newSimulatedTag", "tag", created=True, problems=(401, 403))
    route("get", t + "/pending", "pendingLink", "pending", problems=(401,))
    route("post", t + "/pending", "waitForTag", "pending", "new-pending", problems=write)
    route("delete", t + "/pending", "stopWaiting", "pending", problems=(401,))
    route("get", t + "/{uid}", "lookupTag", "lookup", problems=(422, 429))
    paths[t + "/{uid}/miniatyr"] = {
        "get": {
            "operationId": "miniCardThumbnail",
            "parameters": [
                {"name": "uid", "in": "path", "required": True, "schema": {"type": "string"}}
            ],
            "responses": {
                "200": {
                    "description": "The mini card's thumbnail, checked on every fetch (CAT-109)",
                    "content": {
                        "image/jpeg": {"schema": {"type": "string", "format": "binary"}},
                        "image/webp": {"schema": {"type": "string", "format": "binary"}},
                    },
                },
                "404": {
                    "description": "Catalog säger nej",
                    "content": {"application/json": {"schema": openapi_ref(c + "problem")}},
                },
                "422": {
                    "description": "Catalog säger nej",
                    "content": {"application/json": {"schema": openapi_ref(c + "problem")}},
                },
            },
        }
    }
    route("post", t + "/{uid}/link", "linkTag", "vehicle", "tag-link", problems=write)
    route("get", t + "/{uid}/events", "tagEvents", "tag-event", many=True, problems=(401, 422))
    route("post", v + "/{vehicle}/tags/qr", "newLabel", "vehicle", "new-label", problems=write)
    route(
        "post", t + "/{uid}/notice", "tellTheOwner", "told", "tell", problems=(401, 404, 422, 429)
    )
    route("delete", v + "/{vehicle}/notices/{notice}", "clearNotice", "removed", problems=write)
    s_ = "/api/catalog/1/settings"
    route("get", s_, "ownerSettings", "settings", problems=(401,))
    route("put", s_, "changeOwnerSettings", "settings", "settings", problems=(401, 422))
    route("get", "/api/catalog/1/clubmates", "clubmates", "clubmate", many=True, problems=(401,))
    route(
        "post", v + "/{vehicle}/tags/unlink", "unlinkTag", "vehicle", "tag-unlink", problems=write
    )
    # The pictures (CAT-05, CAT-17, CAT-123–CAT-133). The upload's body is the picture itself.
    pictures = v + "/{vehicle}/pictures"
    backgrounds: JsonSchemaValue = {
        "type": "string",
        "enum": [b.value for b in catalog.PictureBackground],
        "default": catalog.PictureBackground.ORIGINAL.value,
    }
    route("get", pictures, "vehiclePictures", "picture", many=True, problems=(401, 404))
    route(
        "post",
        pictures,
        "addPicture",
        "picture",
        created=True,
        query=(
            ("keep_original", {"type": "boolean", "default": False}),
            ("background", backgrounds),
        ),
        # 402 and 429: the storage over the free level could not be paid (CAT-132).
        problems=(401, 402, 404, 413, 415, 422, 429, 503),
    )
    paths[pictures]["post"]["requestBody"] = {
        "required": True,
        "description": "The picture: at most 15 MB and 40 megapixel (CAT-123).",
        "content": {
            kind: {"schema": {"type": "string", "format": "binary"}}
            for kind in ("image/jpeg", "image/png", "image/webp")
        },
    }
    route("post", pictures + "/{picture}/main", "mainPicture", "picture", many=True, problems=write)
    # Friläggningen (CAT-127–CAT-129): made again from the photo and the mask kept at the upload.
    route(
        "post",
        pictures + "/{picture}/background",
        "pictureBackground",
        "picture",
        "background-change",
        problems=(*write, 402, 429, 503),
    )
    route("delete", pictures + "/{picture}", "removePicture", "removed", problems=write)
    route("get", "/api/catalog/1/storage", "storageUse", "storage-use", problems=(401,))
    # The trip to the meet (#55, CAT-174–CAT-183): the owner's own, so 403 for a shared fleet.
    m = "/api/catalog/1/meets"
    trip_write = (401, 404, 409, 422)
    route("get", m, "trips", "trip-summary", many=True, problems=(401,))
    route("post", m, "newTrip", "trip", "new-trip", created=True, problems=(401, 404, 422))
    route("get", m + "/{meet}", "trip", "trip", problems=(401, 404))
    route("post", m + "/{meet}/vehicles", "packList", "trip", "pack-list", problems=trip_write)
    route("post", m + "/{meet}/ticks", "tick", "trip", "tick-change", problems=trip_write)
    route("post", m + "/{meet}/spot", "spot", "trip", "spot-change", problems=trip_write)
    route("post", m + "/{meet}/tap", "tapInTrip", "trip-tapped", "trip-tap", problems=trip_write)
    route("post", m + "/{meet}/archive", "archiveTrip", "trip", problems=trip_write)
    # Only when Catalog keeps the pictures on its own disk: the signed address is the right.
    paths["/api/catalog/1/pictures/file/{key}"] = {
        "get": {
            "operationId": "pictureFile",
            "security": [],
            "parameters": [
                {"name": "key", "in": "path", "required": True, "schema": {"type": "string"}},
                {"name": "expires", "in": "query", "schema": {"type": "string"}},
                {"name": "sig", "in": "query", "schema": {"type": "string"}},
            ],
            "responses": {
                "200": {
                    "description": "The picture, kept by the browser until the address expires",
                    "content": {
                        kind: {"schema": {"type": "string", "format": "binary"}}
                        for kind in ("image/jpeg", "image/webp")
                    },
                },
                "403": {"description": "The address is not signed by Catalog, or has expired"},
                "404": {"description": "No such picture, or the pictures are in Object Storage"},
            },
        }
    }
    # The reading of a photo with AI (CAT-135–CAT-146): a form with the ask and the photos.
    readings = "/api/catalog/1/readings"
    route(
        "get",
        readings + "/consent",
        "readingConsent",
        "reading-consent",
        problems=(401, 404),
    )
    route(
        "post",
        readings,
        "readPhotos",
        "reading",
        # 402: the balance is short. 409: changed, or reading_busy. 422: consent_required or a
        # photo that cannot be read. 429: ten an hour, with Retry-After. 502: reading_failed.
        problems=(401, 402, 404, 409, 413, 415, 422, 429, 502),
    )
    paths[readings]["post"]["requestBody"] = {
        "required": True,
        "description": "The ask as JSON in the part data, and 1–4 photos in the parts images, "
        "each at most 15 MB and 40 megapixel (CAT-123).",
        "content": {
            "multipart/form-data": {
                "schema": {
                    "type": "object",
                    "properties": {
                        "data": openapi_ref(c + "reading-ask"),
                        "images": {
                            "type": "array",
                            "items": {"type": "string", "format": "binary"},
                            "minItems": 1,
                            "maxItems": 4,
                        },
                    },
                    "required": ["data", "images"],
                },
                "encoding": {
                    "data": {"contentType": "application/json"},
                    "images": {"contentType": "image/jpeg, image/png, image/webp"},
                },
            }
        },
    }
    # Several photos in a batch (#52 del b, CAT-146–CAT-153): a form like the reading's, and
    # the queue, the drafts and Godkänn alla.
    b = "/api/catalog/1/batches"
    batch_write = (401, 404, 409, 422)
    route("get", b, "batches", "batch-summary", many=True, problems=(401, 404))
    route(
        "post",
        b,
        "addBatchPhotos",
        "batch",
        # 403: AI asked by someone who edits. 409: the id is another's. 413: over 60 MB in one
        # request. 422: consent_required, too_many_pictures, or a photo that cannot be read.
        problems=(401, 404, 409, 413, 415, 422),
    )
    paths[b]["post"]["requestBody"] = {
        "required": True,
        "description": "The ask as JSON in the part data, and 1–30 photos in the parts images, "
        "each at most 15 MB and 40 megapixel (CAT-123), at most 60 MB in one request: send the "
        "rest with the same id.",
        "content": {
            "multipart/form-data": {
                "schema": {
                    "type": "object",
                    "properties": {
                        "data": openapi_ref(c + "batch-ask"),
                        "images": {
                            "type": "array",
                            "items": {"type": "string", "format": "binary"},
                            "minItems": 1,
                            "maxItems": catalog.MAX_BATCH_PHOTOS,
                        },
                    },
                    "required": ["data", "images"],
                },
                "encoding": {
                    "data": {"contentType": "application/json"},
                    "images": {"contentType": "image/jpeg, image/png, image/webp"},
                },
            }
        },
    }
    route("get", b + "/{batch}", "batch", "batch", problems=(401, 404))
    route("delete", b + "/{batch}", "removeBatch", "removed", problems=batch_write)
    card = b + "/{batch}/cards/{card}"
    route("post", card, "changeBatchCard", "batch-card", "batch-card-change", problems=batch_write)
    route("delete", card, "removeBatchCard", "removed", problems=batch_write)
    route(
        "post", card + "/retry", "retryBatchCard", "batch-card", "batch-ask", problems=batch_write
    )
    route(
        "post",
        b + "/{batch}/approve",
        "approveBatch",
        "batch",
        "batch-approval",
        # 402 and 429: the storage over the free level could not be paid (CAT-132).
        problems=(*batch_write, 402, 429),
    )

    # Printing and files (#56, CAT-184–CAT-188). The QR labels are printed from the label's own
    # QR code; Tellurian's format is a file each way, and the account export one ZIP.
    def problem_answers(*codes: int) -> dict[str, JsonSchemaValue]:
        return {
            str(code): {
                "description": "Catalog säger nej",
                "content": {"application/json": {"schema": openapi_ref(c + "problem")}},
            }
            for code in codes
        }

    paths[v + "/{vehicle}/tellurian"] = {
        "get": {
            "operationId": "tellurianFile",
            "summary": "Fordonet som en fil i Tellurians format, med EVN delat (CAT-185).",
            "parameters": [
                {"name": "vehicle", "in": "path", "required": True, "schema": {"type": "string"}}
            ],
            "responses": {
                "200": {
                    "description": "The file, named after the litt and the number, to download",
                    "content": {"application/json": {"schema": {"type": "object"}}},
                },
                **problem_answers(401, 404),
            },
        }
    }
    route(
        "post",
        b + "/tellurian",
        "importTellurian",
        "tellurian-import",
        # 409: the id is another batch's. 413: over 60 MB together. 422: not 1–50 files, or more
        # drafts waiting than the owner may have. A file that cannot be read is in the answer.
        problems=(401, 404, 409, 413, 422),
    )
    paths[b + "/tellurian"]["post"]["requestBody"] = {
        "required": True,
        "description": "The ask as JSON in the part data, and 1–50 files in Tellurian's format in "
        "the parts files, each with its name, at most 20 MB each and 60 MB together (CAT-186).",
        "content": {
            "multipart/form-data": {
                "schema": {
                    "type": "object",
                    "properties": {
                        "data": openapi_ref(c + "tellurian-ask"),
                        "files": {
                            "type": "array",
                            "items": {"type": "string", "format": "binary"},
                            "minItems": 1,
                            "maxItems": catalog.MAX_TELLURIAN_FILES,
                        },
                    },
                    "required": ["data", "files"],
                },
                "encoding": {
                    "data": {"contentType": "application/json"},
                    "files": {"contentType": "application/json"},
                },
            }
        },
    }
    paths["/api/catalog/1/export"] = {
        "get": {
            "operationId": "accountExport",
            "summary": "Kontoexport: allt ägaren har, som en ZIP med catalog.json och bilderna "
            "(CAT-188).",
            "responses": {
                "200": {
                    "description": "The ZIP: catalog.json (catalog-export) and the pictures' files",
                    "content": {
                        "application/zip": {"schema": {"type": "string", "format": "binary"}}
                    },
                },
                **problem_answers(401, 404),
            },
        }
    }
    # The prototype catalog (#53 del a, CAT-155–CAT-165, CAT-173). The register is open to all.
    f = "/api/catalog/1/prototypes"
    route("get", f + "/fields", "fieldRegister", "field-register")
    paths[f + "/fields"]["get"]["security"] = []
    route(
        "get",
        f,
        "prototypes",
        "prototype-list",
        query=(("q", text), ("kind", kinds)),
        problems=(401, 422),
    )
    route(
        "post",
        f + "/proposals",
        "proposePrototype",
        "prototype-revision",
        "prototype-proposal",
        created=True,
        problems=(401, 404, 409, 422),
    )
    route(
        "get",
        f + "/proposals/mine",
        "myProposals",
        "prototype-revision",
        many=True,
        problems=(401,),
    )
    route(
        "get",
        f + "/proposals/queue",
        "reviewQueue",
        "prototype-revision",
        many=True,
        problems=(401, 403, 503),
    )
    route(
        "post",
        f + "/proposals/{revision}/review",
        "reviewProposal",
        "prototype-revision",
        "prototype-review",
        problems=(401, 403, 404, 409, 422, 503),
    )
    # The web search (#53 del b, CAT-166–CAT-172, CAT-219): the consent with the price, the
    # search, and one's own search again. 402: the balance is short. 409: changed, or
    # reading_busy. 422: consent_required. 429: ten an hour. 502: reading_failed. 503:
    # search_off without the key at the meter, or unavailable.
    route(
        "get",
        f + "/search",
        "prototypeSearchConsent",
        "prototype-search-consent",
        problems=(401,),
    )
    route(
        "post",
        f + "/search",
        "searchPrototype",
        "prototype-search",
        "prototype-search-ask",
        problems=(401, 402, 409, 422, 429, 502, 503),
    )
    route(
        "get",
        f + "/search/{search}",
        "prototypeSearch",
        "prototype-search",
        problems=(401, 404),
    )
    route("get", f + "/{prototype}", "prototype", "prototype", problems=(401, 404))
    route(
        "post",
        v + "/{vehicle}/prototype",
        "linkPrototype",
        "vehicle",
        "prototype-link",
        problems=write,
    )
    route(
        "put",
        v + "/{vehicle}/prototype",
        "changeTypeData",
        "vehicle",
        "prototype-overrides",
        problems=write,
    )
    route(
        "delete",
        v + "/{vehicle}/prototype",
        "unlinkPrototype",
        "vehicle",
        query=(("version", {"type": "integer"}),),
        problems=write,
    )
    paths[t + "/{uid}/qr.svg"] = {
        "get": {
            "operationId": "tagQrCode",
            "parameters": [
                {"name": "uid", "in": "path", "required": True, "schema": {"type": "string"}}
            ],
            "responses": {
                "200": {
                    "description": "The QR code with the tag's address, for its owner",
                    "content": {"image/svg+xml": {"schema": {"type": "string"}}},
                },
                "404": {
                    "description": "Catalog säger nej",
                    "content": {"application/json": {"schema": openapi_ref(c + "problem")}},
                },
            },
        }
    }
    # A fleet shared with the person (#49): ?fleet=<owner> works in it, with the right ID says
    # now. 403 when only the owner may, 503 when ID does not answer (CAT-49, KONTO-34).
    fleet_param: JsonSchemaValue = {
        "name": "fleet",
        "in": "query",
        "description": "The owner's id, to work in a fleet shared with the person.",
        "schema": {"type": "string", "format": "uuid"},
    }
    for path, methods in paths.items():
        if not path.startswith(
            (
                "/api/catalog/1/vehicles",
                "/api/catalog/1/places",
                "/api/catalog/1/storage",
                "/api/catalog/1/meets",
                "/api/catalog/1/readings",
                "/api/catalog/1/batches",
                "/api/catalog/1/export",
            )
        ):
            continue
        for entry in methods.values():
            entry.setdefault("parameters", []).append(fleet_param)
            for code in (403, 503):
                entry["responses"][str(code)] = {
                    "description": "Catalog säger nej",
                    "content": {"application/json": {"schema": openapi_ref(c + "problem")}},
                }
    return (
        json.dumps(
            {
                "openapi": "3.1.0",
                "info": {"title": "TrainMeet Catalog · kontrakten", "version": "1"},
                "paths": paths,
                "components": {
                    "schemas": components([s for s in CONTRACTS if s.startswith(CATALOG_PREFIX)]),
                    "securitySchemes": {
                        "session": {"type": "apiKey", "in": "cookie", "name": "catalog_session"}
                    },
                },
                "security": [{"session": []}],
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n"
    )


def id_openapi() -> str:
    """TrainMeet ID's own API (#67, KONTO-34). The person's session is a cookie; an app asks
    with an access token from Keycloak's client credentials."""
    paths: dict[str, dict[str, JsonSchemaValue]] = {}
    c = "trainmeet.id-1."

    def route(
        method: str,
        path: str,
        operation: str,
        response: str | None,
        request: str | None = None,
        *,
        many: bool = False,
        created: bool = False,
        query: tuple[str, ...] = (),
        problems: tuple[int, ...] = (),
        app: bool = False,
    ) -> None:
        responses: dict[str, JsonSchemaValue] = {}
        if response is not None:
            body = openapi_ref(c + response)
            if many:
                body = {"type": "array", "items": body}
            responses["201" if created else "200"] = {
                "description": "OK",
                "content": {"application/json": {"schema": body}},
            }
        for code in problems:
            responses[str(code)] = {
                "description": "ID säger nej",
                "content": {"application/json": {"schema": openapi_ref(c + "problem")}},
            }
        entry: JsonSchemaValue = {"operationId": operation, "responses": responses}
        if request:
            entry["requestBody"] = {
                "required": True,
                "content": {"application/json": {"schema": openapi_ref(c + request)}},
            }
        params = [
            {"name": part[1:-1], "in": "path", "required": True, "schema": {"type": "string"}}
            for part in path.split("/")
            if part.startswith("{")
        ]
        params += [
            {"name": name, "in": "query", "required": app, "schema": {"type": "string"}}
            for name in query
        ]
        if params:
            entry["parameters"] = params
        if app:
            entry["security"] = [{"app": []}]
        paths.setdefault(path, {})[method] = entry

    a = "/api/id/1"
    write = (401, 403, 404, 409, 422)
    route("get", "/api/version", "idVersion", "version")
    route("get", a + "/session", "idSession", "session")
    route("delete", a + "/session", "idLogOut", "session")
    for path, operation, query in (
        (a + "/login", "idLogIn", ("next", "lang")),
        (a + "/login/callback", "idLoginCallback", ("code", "state", "error")),
    ):
        paths[path] = {
            "get": {
                "operationId": operation,
                "parameters": [
                    {"name": name, "in": "query", "schema": {"type": "string"}} for name in query
                ],
                "responses": {"303": {"description": "Vidare, med Location."}},
            }
        }
    route("get", a + "/clubs", "clubs", "club", many=True, problems=(401,))
    route("post", a + "/clubs", "createClub", "club", "club-name", created=True, problems=write)
    route("get", a + "/clubs/{club}", "clubPage", "club-page", problems=(401, 404))
    route(
        "post",
        a + "/clubs/{club}/invitations",
        "inviteToClub",
        "invitation",
        "invite",
        created=True,
        problems=(*write, 503),
    )
    route(
        "put",
        a + "/clubs/{club}/members/{member}",
        "changeClubRole",
        "club-page",
        "club-role-change",
        problems=write,
    )
    route(
        "delete",
        a + "/clubs/{club}/members/{member}",
        "removeMember",
        "club-page",
        problems=write,
    )
    route("get", a + "/account/removal", "removalPlan", "removal-plan", problems=(401,))
    route("get", a + "/account/export", "exportAccount", "account-export", problems=(401, 503))
    route(
        "post",
        a + "/account/remove",
        "removeAccount",
        "removed-session",
        "remove-account",
        problems=(401, 409, 422, 503),
    )
    route("get", a + "/fleets", "myFleets", "fleet-access", many=True, problems=(401,))
    route("get", a + "/fleets/{owner}", "fleetPage", "fleet-page", problems=(401, 403, 404))
    route(
        "post",
        a + "/fleets/{owner}/invitations",
        "inviteToFleet",
        "invitation",
        "fleet-invite",
        created=True,
        problems=(*write, 503),
    )
    route("get", a + "/resources", "myResources", "resource-access", many=True, problems=(401,))
    route(
        "get",
        a + "/resources/{kind}/{resource}",
        "resourcePage",
        "resource-page",
        problems=(401, 403, 404, 422),
    )
    route(
        "post",
        a + "/resources/{kind}/{resource}/invitations",
        "inviteToResource",
        "invitation",
        "fleet-invite",
        created=True,
        problems=(*write, 503),
    )
    route("delete", a + "/grants/{grant}", "removeGrant", "removed", problems=write)
    route(
        "post",
        a + "/clubs/{club}/meets",
        "createMeet",
        "meet",
        "new-meet",
        created=True,
        problems=write,
    )
    route("get", a + "/meets", "meets", "meet", many=True, problems=(401,))
    route("get", a + "/meets/{meet}", "meetPage", "meet-page", problems=(401, 404))
    route("put", a + "/meets/{meet}", "changeMeet", "meet-page", "new-meet", problems=write)
    route("delete", a + "/meets/{meet}", "removeMeet", "removed", problems=write)
    route(
        "post", a + "/meets/{meet}/grants", "giveAtMeet", "meet-page", "meet-grant", problems=write
    )
    route(
        "post", a + "/help", "sendHelp", "help-sent", "help-request", problems=(401, 422, 429, 503)
    )
    route("get", a + "/invitations", "invitations", "invitation", many=True, problems=(401,))
    route(
        "post",
        a + "/invitations/{invitation}/answer",
        "answerInvitation",
        "invitation",
        "answer",
        problems=write,
    )
    route(
        "delete", a + "/invitations/{invitation}", "withdrawInvitation", "removed", problems=write
    )
    route(
        "get",
        a + "/apps/access",
        "appAccess",
        "access",
        query=("person", "resource"),
        problems=(401, 422),
        app=True,
    )
    route(
        "post",
        a + "/apps/gone",
        "appPeopleGone",
        "people-gone",
        "people-ask",
        problems=(401, 403, 422),
        app=True,
    )
    route(
        "get",
        a + "/apps/switcher",
        "appSwitcher",
        "switcher",
        query=("person",),
        problems=(401, 422),
        app=True,
    )
    route("get", a + "/keys", "ticketKeys", "ticket-keys")
    route(
        "get",
        a + "/apps/driver-profile",
        "readDriverCard",
        "driver-profile",
        problems=(401, 403, 503),
        app=True,
    )
    route(
        "post",
        a + "/apps/driver-profile",
        "saveDriverCard",
        "driver-profile",
        "save-driver",
        problems=(401, 403, 409, 422, 503),
        app=True,
    )
    route(
        "post",
        a + "/apps/tickets",
        "appTicket",
        "ticket",
        "ticket-request",
        problems=(401, 403, 404, 422),
        app=True,
    )
    route(
        "get",
        a + "/apps/meets",
        "appMeets",
        "meet",
        many=True,
        query=("person",),
        problems=(401, 422),
        app=True,
    )
    route(
        "get",
        a + "/apps/fleets",
        "appFleets",
        "fleet-access",
        many=True,
        query=("person",),
        problems=(401, 422),
        app=True,
    )
    # The app that owns a module or a station says who owns it, and asks what is shared.
    route(
        "put",
        a + "/apps/resources/{kind}/{resource}",
        "keepResource",
        "resource-kept",
        "owned-resource",
        problems=(401, 403, 422),
        app=True,
    )
    route(
        "delete",
        a + "/apps/resources/{kind}/{resource}",
        "dropResource",
        "resource-kept",
        problems=(401, 403, 422),
        app=True,
    )
    route(
        "get",
        a + "/apps/resources",
        "appResources",
        "resource-access",
        many=True,
        query=("person", "kind"),
        problems=(401, 422),
        app=True,
    )
    # The person's clubs, for CAD's visibility klubben (#89, CAD-05).
    route(
        "get",
        a + "/apps/clubs",
        "appClubs",
        "club",
        many=True,
        query=("person",),
        problems=(401, 422),
        app=True,
    )
    route(
        "get",
        a + "/apps/clubmates",
        "appClubmates",
        "clubmate",
        many=True,
        query=("person",),
        problems=(401, 422),
        app=True,
    )
    # TrainMeet tokens (#79, TOKEN-08): the person's balances, and the apps' reservations.
    route("get", a + "/tokens", "tokens", "token-balance", many=True, problems=(401,))
    # Köpen (TOKEN-02, TOKEN-11): Stripe Checkout, in test mode until MOMS is decided.
    route("get", a + "/tokens/use", "tokenUse", "token-use", problems=(401,))
    route("get", a + "/tokens/shop", "tokenShop", "token-shop", problems=(401,))
    # Ägarsidan (TOKEN-05, TOKEN-18): for TrainMeet's owners.
    route("get", a + "/owner", "ownerPage", "owner-page", problems=(401, 403))
    route(
        "put",
        a + "/owner/settings",
        "changeOwnerSettings",
        "owner-page",
        "token-settings",
        problems=(401, 403, 422),
    )
    # Granskare i Catalog (KONTO-30, ID6, CAT-165): given and taken on the owner page.
    route("get", a + "/owner/reviewers", "reviewers", "grant", many=True, problems=(401, 403))
    route(
        "post",
        a + "/owner/reviewers",
        "giveReviewer",
        "grant",
        "reviewer-grant",
        many=True,
        problems=(401, 403, 404, 422),
    )
    route(
        "delete",
        a + "/owner/reviewers/{reviewer}",
        "takeReviewer",
        "grant",
        many=True,
        problems=(401, 403, 404, 422),
    )
    # Egen AI på kontot (TOKEN-03): the answer to GET is null when none is connected.
    route(
        "get",
        a + "/tokens/own-ai",
        "ownAi",
        "own-ai-state",
        query=("owner",),
        problems=(401, 403, 404, 422),
    )
    route(
        "put",
        a + "/tokens/own-ai",
        "connectOwnAi",
        "own-ai-state",
        "own-ai-change",
        query=("owner",),
        problems=(401, 403, 404, 422),
    )
    route(
        "delete",
        a + "/tokens/own-ai",
        "removeOwnAi",
        None,
        query=("owner",),
        problems=(401, 403, 404, 422),
    )
    route(
        "post",
        a + "/tokens/purchases",
        "buyTokens",
        "token-checkout",
        "token-purchase",
        problems=(401, 403, 404, 422, 502, 503),
    )
    paths[a + "/stripe/webhook"] = {
        "post": {
            "operationId": "stripeWebhook",
            "summary": "Stripe säger att en betalning är klar. Signerad av Stripe.",
            "security": [],
            "parameters": [
                {
                    "name": "Stripe-Signature",
                    "in": "header",
                    "required": True,
                    "schema": {"type": "string"},
                }
            ],
            "requestBody": {
                "required": True,
                "content": {"application/json": {"schema": {"type": "object"}}},
            },
            "responses": {
                "200": {"description": "Mottagen."},
                "400": {"description": "Signaturen stämmer inte."},
            },
        }
    }
    route(
        "get",
        a + "/apps/tokens",
        "appTokens",
        "token-balance",
        query=("person", "owner"),
        problems=(401, 403, 404, 422),
        app=True,
    )
    route(
        "post",
        a + "/apps/tokens/reservations",
        "appReserveTokens",
        "token-reservation",
        "token-reserve",
        created=True,
        problems=(401, 402, 403, 404, 409, 422),
        app=True,
    )
    route(
        "post",
        a + "/apps/tokens/reservations/{reservation}/draw",
        "appDrawTokens",
        "token-reservation",
        "token-draw",
        problems=(401, 404, 409, 422),
        app=True,
    )
    route(
        "post",
        a + "/apps/tokens/reservations/{reservation}/return",
        "appReturnTokens",
        "token-reservation",
        problems=(401, 404, 409),
        app=True,
    )
    # A web search's tokens come back when its prototype is approved (CAT-172): once, and only
    # for a reservation that paid for a search (422 otherwise; 409 when it is not drawn yet).
    route(
        "post",
        a + "/apps/tokens/reservations/{reservation}/refund",
        "appRefundTokens",
        "token-reservation",
        problems=(401, 403, 404, 409, 422),
        app=True,
    )
    # Mätaren (TOKEN-28): TrainMeets AI with the reservation.
    route(
        "post",
        a + "/apps/meter",
        "appReadWithMeter",
        "meter-answer",
        "meter-read",
        problems=(401, 404, 409, 422, 502, 503),
        app=True,
    )
    route(
        "get",
        a + "/apps/meter/{reservation}/answer",
        "appPaidAnswer",
        "meter-answer",
        problems=(401, 404, 409, 410),
        app=True,
    )
    # Webbsökningen (TOKEN-30, C40): Claude's web search at Anthropic, only for Catalog (403).
    # 503 without the key (CAT-219) or when the month's budget is used; 502 when the search
    # failed, and nothing was drawn.
    route(
        "get",
        a + "/apps/meter/search",
        "appSearchState",
        "meter-search-state",
        problems=(401,),
        app=True,
    )
    route(
        "post",
        a + "/apps/meter/search",
        "appSearchWithMeter",
        "meter-search-answer",
        "meter-search",
        problems=(401, 403, 404, 409, 422, 502, 503),
        app=True,
    )
    return (
        json.dumps(
            {
                "openapi": "3.1.0",
                "info": {"title": "TrainMeet ID · kontrakten", "version": "1"},
                "paths": paths,
                "components": {
                    "schemas": components([s for s in CONTRACTS if s.startswith(ID_PREFIX)]),
                    "securitySchemes": {
                        "session": {"type": "apiKey", "in": "cookie", "name": "id_session"},
                        "app": {"type": "http", "scheme": "bearer", "bearerFormat": "JWT"},
                    },
                },
                "security": [{"session": []}],
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n"
    )


def tkl_openapi() -> str:
    """TrainMeet TKL's own API, between its server and its web app (KLAR-22). The session is a
    cookie set when the PIN unlocks TKL. The hub's station protocol is in openapi.json."""
    paths: dict[str, dict[str, JsonSchemaValue]] = {}
    t = "trainmeet.tkl-1."
    st = "trainmeet.station-1."

    def route(
        method: str,
        path: str,
        operation: str,
        response: str | None,
        request: str | None = None,
        *,
        many: bool = False,
        stream: bool = False,
        query: dict[str, JsonSchemaValue] | None = None,
    ) -> None:
        responses: dict[str, JsonSchemaValue] = {"204": {"description": "No Content"}}
        if response is not None:
            body = openapi_ref(response)
            if many:
                body = {"type": "array", "items": body}
            media = "application/json"
            if stream:
                body, media = {"type": "string", "x-event-schema": body}, "text/event-stream"
            responses = {"200": {"description": "OK", "content": {media: {"schema": body}}}}
        entry: JsonSchemaValue = {"operationId": operation, "responses": responses}
        if request:
            entry["requestBody"] = {
                "required": True,
                "content": {"application/json": {"schema": openapi_ref(request)}},
            }
        params = [
            {"name": name, "in": "path", "required": True, "schema": {"type": "string"}}
            for part in path.split("/")
            if part.startswith("{")
            for name in [part[1 : part.index("}")]]
        ]
        for name, schema in (query or {}).items():
            required = "default" not in schema
            params.append({"name": name, "in": "query", "required": required, "schema": schema})
        if params:
            entry["parameters"] = params
        paths.setdefault(path, {})[method] = entry

    a = "/api/tkl/1"
    route("get", a + "/state", "tklState", t + "state")
    route("get", a + "/program", "tklProgram", t + "program")
    route("post", a + "/program", "tklUpdate", t + "program", t + "update")
    route("post", a + "/setup", "tklSetUp", t + "state", t + "setup")
    route("post", a + "/unlock", "tklUnlock", t + "state", t + "unlock")
    route("post", a + "/lock", "tklLock", t + "state")
    route("post", a + "/pin", "tklPin", None, t + "pin-change")
    route("get", a + "/studio", "tklStudio", t + "studio")
    route("put", a + "/studio", "tklSaveList", t + "studio", "trainmeet.station-outside-1")
    route("post", a + "/studio/version", "tklNewVersion", t + "studio")
    for action, suffix in (("put", "/studio"), ("post", "/studio/version")):
        outside = paths[a + suffix][action]
        outside.setdefault("parameters", []).append(
            {
                "name": "X-TrainMeet-Outside",
                "in": "header",
                "schema": {"type": "string"},
                "description": "Granskat underlag från Utsidan. Valfritt för äldre klienter.",
            }
        )
        outside["responses"]["412"] = {"description": "Granska den ändrade utsidan."}
    route("get", a + "/hubs", "tklHubs", t + "found-hub", many=True)
    route("get", a + "/connection", "tklConnection", t + "connection")
    route("post", a + "/connection", "tklConnect", t + "connection", t + "connect")
    route("delete", a + "/connection", "tklDisconnect", t + "connection")
    route("get", a + "/places/{place}", "tklPlace", t + "view")
    route("post", a + "/commands", "tklCommand", st + "reply", t + "command")
    route("post", a + "/places/{place}/exits", "tklExit", t + "view", st + "exit-answer")
    route("post", a + "/places/{place}/tracks", "tklTrack", t + "view", st + "track-answer")
    route("get", a + "/places/{place}/events", "tklEvents", st + "event", stream=True)
    route("get", a + "/id", "tklId", t + "id-state")
    route("post", a + "/id/logout", "tklIdLogOut", t + "id-state")
    route("post", a + "/id/save", "tklSaveInCloud", t + "saved", t + "save")
    # TKL i molnet (#88, TKL5): the station belongs to the account; Dina stationer from Synk, a
    # working copy opened from it, and the meets the account may join (TKLMOLN-02, TKLMOLN-03).
    k = a + "/konto"
    route("get", k + "/stationer", "tklCloudStations", t + "cloud-stations")
    route(
        "get",
        k + "/stationer/{station_id}/kort",
        "tklStationCard",
        t + "station-card",
        query={"version": {"type": "integer", "minimum": 1, "maximum": 2**31 - 1}},
    )
    route("post", k + "/stationer", "tklNewStation", t + "state", t + "new-station")
    route(
        "post",
        k + "/stationer/{station_id}/oppna",
        "tklOpenStation",
        t + "state",
        query={
            "version": {
                "type": ["integer", "null"],
                "minimum": 1,
                "maximum": 2**31 - 1,
                "default": None,
            }
        },
    )
    route("post", a + "/fjarr/setup", "tklRemoteSetUp", t + "state", t + "remote-setup")
    for path in (
        a + "/id/save",
        a + "/id/logout",
        k + "/stationer",
        k + "/stationer/{station_id}/oppna",
        a + "/fjarr/setup",
    ):
        copy = paths[path]["post"]
        if path in (k + "/stationer", a + "/fjarr/setup"):
            copy["responses"]["201"] = copy["responses"].pop("200")
        copy.setdefault("parameters", []).append(
            {
                "name": "X-TrainMeet-Copy",
                "in": "header",
                "schema": {"type": "string"},
                "description": (
                    "Granskad version i lokal TKL eller arbetskopia i molnet. "
                    "Krävs vid stationsbyte med utkast."
                ),
            }
        )
        copy["responses"]["412"] = {"description": "Granska den aktuella arbetskopian igen."}
    route("get", k + "/traffar", "tklMeets", t + "meets")
    route("get", a + "/studio/sparplan", "tklStationPlan", t + "station-plan")
    route("get", a + "/studio/model", "tklStationModel", t + "track-plan")
    route("put", a + "/studio/model", "tklImportModel", t + "track-plan", STATION_MODEL)
    route("delete", a + "/studio/model", "tklForgetModel", t + "studio")
    route("get", a + "/referens", "tklReferences", t + "reference", many=True)
    route("get", a + "/referens/{station_id}", "tklReference", t + "track-plan")
    route("post", a + "/referens/{station_id}/use", "tklUseReference", t + "track-plan")
    for action, suffix in (
        ("put", "/studio/model"),
        ("delete", "/studio/model"),
        ("post", "/referens/{station_id}/use"),
    ):
        replace = paths[a + suffix][action]
        replace.setdefault("parameters", []).append(
            {
                "name": "X-TrainMeet-Station",
                "in": "header",
                "schema": {"type": "string"},
                "description": "Granskat underlag från Spårplan. Valfritt för äldre klienter.",
            }
        )
        replace["responses"]["409"] = {"description": "Utkast eller pågående trafik."}
        replace["responses"]["412"] = {"description": "Granska den ändrade stationen på nytt."}
    # Rita (#85): the drawing on the grid, kept as a draft until it is taken into use.
    route("get", a + "/studio/rita", "tklRita", t + "rita")
    route("put", a + "/studio/rita", "tklSaveDrawing", t + "rita", t + "drawing")
    route("post", a + "/studio/rita/panel", "tklPreviewDrawing", t + "track-plan", t + "drawing")
    use = a + "/studio/rita/use"
    route("post", use, "tklUseDrawing", t + "rita", t + "cad-review")
    paths[use]["post"]["requestBody"]["required"] = False
    route("delete", a + "/studio/rita", "tklForgetDrawing", t + "rita")
    # Ladda upp ritning (#89 del c4): TrainMeet CAD reads the drawing; Förslaget is Rita's draft.
    rd = a + "/studio/ritning"
    cd = "trainmeet.cad-1."
    route("get", rd, "tklUpload", t + "upload")
    route("post", rd, "tklUploadDrawing", t + "upload", query={"namn": {"type": "string"}})
    paths[rd]["post"]["requestBody"] = {
        "required": True,
        "description": "The drawing as it is: a PDF, an SVG, or a JPEG, PNG or WebP picture.",
        "content": {"application/octet-stream": {"schema": {"type": "string", "format": "binary"}}},
    }
    route("get", rd + "/{job}", "tklUploadJob", t + "upload")
    route("post", rd + "/{job}/read", "tklUploadRead", t + "upload", cd + "drawing-read-ask")
    route("post", rd + "/{job}/answers", "tklUploadAnswers", t + "upload", cd + "drawing-answers")
    route("get", rd + "/{job}/underlag", "tklUploadUnderlay", None)
    paths[rd + "/{job}/underlag"]["get"]["responses"] = {
        "200": {
            "description": "The straightened drawing",
            "content": {
                "image/png": {"schema": {"type": "string", "format": "binary"}},
                "image/jpeg": {"schema": {"type": "string", "format": "binary"}},
            },
        }
    }
    route("post", rd + "/{job}/forslag", "tklUploadProposal", t + "rita")
    # JMRI is a drawing only (TKL41). Only the second request makes a draft.
    jmri = a + "/studio/rita/jmri"
    selected = jmri + "/{panel}/forslag"
    route("post", jmri, "tklJmriPanels", t + "jmri")
    route(
        "post",
        selected,
        "tklJmriProposal",
        t + "rita",
        query={"spakar": {"type": "boolean", "default": False}},
    )
    for path in (jmri, selected):
        paths[path]["post"]["requestBody"] = {
            "required": True,
            "description": "En XML-fil från JMRI Layout Editor, även i zip.",
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            },
        }
    proposal = paths[selected]["post"]
    proposal["parameters"].append(
        {
            "name": "X-TrainMeet-Drawing",
            "in": "header",
            "required": True,
            "schema": {"type": "string"},
            "description": "Granskad revision från Rita.",
        }
    )
    proposal["responses"]["412"] = {"description": "Ritningen har ändrats. Granska den på nytt."}
    # Från CAD (#89 del d2): the person's assemblies and modules in CAD; Gör förslaget is Rita's
    # draft, with the difference against what the station had.
    fc = a + "/studio/fran-cad"
    route("get", fc, "tklFromCad", t + "from-cad")
    route("post", fc + "/{kind}/{source}/forslag", "tklFromCadProposal", t + "cad-import")
    for action, path in (
        ("put", a + "/studio/rita"),
        ("delete", a + "/studio/rita"),
        ("post", use),
        ("post", rd + "/{job}/forslag"),
        ("post", fc + "/{kind}/{source}/forslag"),
    ):
        change = paths[path][action]
        change.setdefault("parameters", []).append(
            {
                "name": "X-TrainMeet-Drawing",
                "in": "header",
                "schema": {"type": "string"},
                "description": "Granskad revision från Rita. Valfri för äldre klienter.",
            }
        )
        change["responses"]["412"] = {"description": "Ritningen har ändrats. Granska den på nytt."}
    # Mätbilden under i Foto (#89 del d4): the measuring images kept with the station.
    mb = a + "/matbilden"
    route("get", mb, "tklImageUnder", t + "image-under")
    route("put", mb, "tklChooseImageUnder", t + "image-under", t + "image-under-choice")
    route(
        "get",
        mb + "/{module}/{version}",
        "tklImageUnderImage",
        None,
        query={"bild": {"type": "string", "format": "uuid", "default": None}},
    )
    paths[mb + "/{module}/{version}"]["get"]["responses"] = {
        "200": {
            "description": "The measuring image, JPEG at 1 px per mm",
            "content": {"image/jpeg": {"schema": {"type": "string", "format": "binary"}}},
        },
        "404": {"description": "Den angivna mätbilden används inte av stationen."},
    }
    # Studio, Dela stationen (#87 del b): the parts, kept as a draft until they are used.
    route("get", a + "/studio/dela", "tklParts", t + "dela")
    route("put", a + "/studio/dela", "tklSaveParts", t + "dela", t + "dela-edit")
    route("post", a + "/studio/dela/use", "tklUseParts", t + "dela")
    route("delete", a + "/studio/dela", "tklForgetParts", t + "dela")
    for action, path in (
        ("put", a + "/studio/dela"),
        ("delete", a + "/studio/dela"),
        ("post", a + "/studio/dela/use"),
    ):
        change = paths[path][action]
        change.setdefault("parameters", []).append(
            {
                "name": "X-TrainMeet-Parts",
                "in": "header",
                "schema": {"type": "string"},
                "description": "Granskat underlag i Dela stationen. Valfritt för äldre klienter.",
            }
        )
        change["responses"]["412"] = {"description": "Granska den ändrade stationen och delarna."}
    # Manöver, the owner's free panel (STV-46): station settings, versioned with the model.
    route("get", a + "/studio/manover", "tklManover", t + "manover")
    route("put", a + "/studio/manover", "tklSaveManover", t + "manover", t + "manover")
    # Ställverket at level 1–2 (#84).
    s = a + "/stallverk"
    answer = t + "interlocking-answer"
    route("get", s, "tklInterlocking", t + "interlocking")
    wait_query: dict[str, JsonSchemaValue] = {
        "after": {"type": "integer", "minimum": 0},
        "seconds": {"type": "number", "minimum": 0, "maximum": 30, "default": 25},
    }
    route("get", s + "/wait", "tklInterlockingWait", t + "interlocking-wait", query=wait_query)
    start_query: dict[str, JsonSchemaValue] = {
        "start": {"type": "string", "minLength": 1, "maxLength": 80}
    }
    route("get", s + "/targets", "tklTargets", t + "interlocking-targets", query=start_query)
    route("post", s + "/route", "tklSetRoute", answer, t + "route-ask")
    route("post", s + "/release", "tklRelease", answer, t + "route-ref")
    route("post", s + "/emergency-release", "tklEmergencyRelease", answer, t + "emergency-release")
    route("post", s + "/lever", "tklLayLever", answer, t + "lever-ask")
    route("post", s + "/step", "tklStep", answer, t + "route-ref")
    route("post", s + "/arrive", "tklArrive", answer, t + "route-ref")
    route("post", s + "/depart", "tklDepart", answer, t + "route-ref")
    route("post", s + "/train", "tklPutTrain", answer, t + "train-put")
    route("post", s + "/train/remove", "tklRemoveTrain", answer, t + "train-ref")
    route("post", s + "/reset", "tklReset", answer, t + "reset")
    route("post", s + "/function", "tklPanelFunction", answer, t + "function-ask")
    # Fjärrstyrning (#36 del b): Studio's choice, and a station automat on the spot (FR25).
    route("get", a + "/studio/fjarrstyrning", "tklFjarrStudio", t + "fjarr-studio")
    route(
        "put", a + "/studio/fjarrstyrning", "tklSaveFjarr", t + "fjarr-studio", t + "fjarr-choice"
    )
    route("post", s + "/automat", "tklStationAutomat", answer, t + "automat-ask")
    # Delställverk (#87): the station's answers, and a part's own screen at /del/<id>.
    route("post", s + "/parts/reply", "tklPartReply", answer, t + "part-reply")
    route("post", s + "/parts/ring-answer", "tklPartRingAnswer", answer, t + "part-ref")
    route("post", s + "/ready/move", "tklReadyMove", answer, t + "ready-move")
    route("post", s + "/ready/sent", "tklReadySent", answer, t + "ready-ref")
    pa = s + "/parts/{part}"
    route("get", pa + "/trains", "tklPartTrains", t + "part-trains")
    route("get", pa + "/targets", "tklPartTargets", t + "interlocking-targets", query=start_query)
    route("post", pa + "/route", "tklPartRoute", answer, t + "route-ask")
    route("post", pa + "/release", "tklPartRelease", answer, t + "route-ref")
    route("post", pa + "/lever", "tklPartLever", answer, t + "lever-ask")
    route("post", pa + "/street", "tklPartStreet", answer, t + "part-street-ask")
    route("post", pa + "/request", "tklPartRequest", answer, t + "part-request-ask")
    route("post", pa + "/return", "tklPartReturn", answer, t + "part-request-ref")
    route("post", pa + "/done", "tklPartDone", answer)
    route("post", pa + "/gates", "tklPartGates", answer)
    route("post", pa + "/ring", "tklPartRing", answer)
    route("post", pa + "/fika", "tklPartFika", answer, t + "part-fika")
    route("post", pa + "/ready", "tklPartReady", answer, t + "ready-ask")
    # Studio's Koppla in at level 3 (#85).
    k = a + "/studio/koppla-in"
    koppla = t + "koppla-in"
    route("get", k, "tklKopplaIn", koppla)
    route("get", k + "/ports", "tklPorts", t + "port", many=True)
    route("post", k + "/connect", "tklLoconetConnect", koppla, t + "loconet-connect")
    route("post", k + "/disconnect", "tklLoconetDisconnect", koppla)
    route("post", k + "/discover", "tklDiscover", koppla)
    route("put", k + "/card", "tklCardModule", koppla, t + "card-module")
    route("put", k + "/object", "tklObjectChange", koppla, t + "object-change")
    route("post", k + "/learn", "tklLearn", koppla, t + "learn-ask")
    route("post", k + "/answer", "tklLearnAnswer", koppla, t + "learn-answer")
    route("post", k + "/level", "tklLevel", koppla, t + "level-ask")
    for action, suffix in (
        ("put", "object"),
        ("post", "learn"),
        ("post", "answer"),
        ("post", "level"),
    ):
        wiring = paths[f"{k}/{suffix}"][action]
        wiring.setdefault("parameters", []).append(
            {
                "name": "X-TrainMeet-Model",
                "in": "header",
                "schema": {"type": "string"},
                "description": "Granskad stationsmodell från Koppla in. Valfri för äldre klienter.",
            }
        )
        wiring["responses"]["412"] = {"description": "Stationen har ändrats. Granska den på nytt."}
    route("get", k + "/lyssna", "tklListen", t + "listen")
    route("post", k + "/latsas", "tklPretend", koppla, t + "pretend-ask")
    # Studio's Prova (#85 del c).
    pr = a + "/studio/prova"
    shown_prova = t + "prova"
    route("get", pr, "tklProva", shown_prova)
    route("post", pr + "/start", "tklProvaStart", shown_prova)
    route("post", pr + "/stop", "tklProvaStop", shown_prova)
    route("post", pr + "/provkor/start", "tklProvkorStart", shown_prova)
    route("post", pr + "/provkor/answer", "tklProvkorAnswer", shown_prova, t + "provkor-answer")
    route("post", pr + "/provkor/stop", "tklProvkorStop", shown_prova)
    # Stream Deck (#86 del a): the profile, every key's face, press, hold, dial and touch.
    d = a + "/deck"
    deck = t + "deck-view"
    route("get", d + "/models", "tklDeckModels", t + "deck-model", many=True)
    model_query: dict[str, JsonSchemaValue] = {
        "model": {"type": "string", "enum": [m.value for m in tkl.DeckModelId]}
    }
    route("get", d + "/profile", "tklDeckProfile", t + "deck-profile", query=model_query)
    route("post", d + "/{serial}", "tklDeckOpen", deck, t + "deck-open")
    route("get", d + "/{serial}", "tklDeck", deck)
    route("post", d + "/{serial}/press", "tklDeckPress", deck, t + "deck-press")
    route("post", d + "/{serial}/dial", "tklDeckDial", deck, t + "deck-dial")
    route("post", d + "/{serial}/touch", "tklDeckTouch", deck, t + "deck-touch")
    route("get", d + "/{serial}/wait", "tklDeckWait", t + "interlocking-wait", query=wait_query)
    # Stream Deck (#86 del b): real decks, their status, and every key as a picture.
    route("get", a + "/decks", "tklDecks", t + "decks")
    route("post", d + "/{serial}/close", "tklDeckClose", None)
    png: JsonSchemaValue = {
        "200": {
            "description": "PNG, med ETag; samma bild igen är 304.",
            "content": {"image/png": {"schema": {"type": "string", "format": "binary"}}},
        },
        "304": {"description": "Not Modified"},
    }
    pictures: list[tuple[str, str, dict[str, JsonSchemaValue]]] = [
        (
            "/ingen-kontakt.png",
            "tklDeckNoContactPicture",
            {
                "size": {"type": "integer", "minimum": 32, "maximum": 256, "default": 72},
                "height": {"type": "integer", "minimum": 32, "maximum": 256},
            },
        ),
        (
            "/{serial}/key/{index}.png",
            "tklDeckKeyPicture",
            {
                "size": {"type": "integer", "minimum": 32, "maximum": 256, "default": 72},
                "height": {"type": "integer", "minimum": 32, "maximum": 256},
                "phase": {"type": "integer", "minimum": 0, "maximum": 1, "default": 0},
            },
        ),
        (
            "/{serial}/strip.png",
            "tklDeckStripPicture",
            {
                "width": {"type": "integer", "minimum": 100, "maximum": 2000, "default": 800},
                "height": {"type": "integer", "minimum": 20, "maximum": 400, "default": 100},
            },
        ),
        (
            "/{serial}/info.png",
            "tklDeckInfoPicture",
            {
                "width": {"type": "integer", "minimum": 100, "maximum": 2000, "default": 248},
                "height": {"type": "integer", "minimum": 20, "maximum": 400, "default": 58},
            },
        ),
    ]
    for tail, operation, picture_query in pictures:
        route("get", d + tail, operation, None, query=picture_query)
        paths[d + tail]["get"]["responses"] = png
        for param in paths[d + tail]["get"]["parameters"]:
            if param["name"] == "height" and "default" not in param["schema"]:
                param["required"] = False  # a tall key, as Studio's; else as wide as `size`
    route("get", a + "/deck-favoriter", "tklDeckFavourites", t + "deck-favourites")
    route("post", a + "/deck-favoriter", "tklDeckPin", t + "deck-favourites", t + "deck-pin")
    # Stream Deck (#86 del c): Studio, Deck, and Studio, Inställningar, Stream Deck.
    route("put", d + "/{serial}", "tklDeckSettings", t + "deck-status", t + "deck-change")
    route("delete", d + "/{serial}", "tklDeckForget", None)
    route("post", d + "/{serial}/blinka", "tklDeckBlink", t + "deck-status")
    # Ett deck i en Network Dock flyttas hit från en annan TKL (#359).
    route("post", d + "/{serial}/ta-over", "tklDeckTake", t + "decks")
    sd = a + "/studio/stream-deck"
    studio_deck = t + "deck-studio"
    size_query: dict[str, JsonSchemaValue] = {
        "size": {"type": "string", "enum": [m.value for m in tkl.DeckModelId], "default": "15"}
    }
    route("get", sd, "tklStreamDeck", studio_deck, query=size_query)
    route("put", sd, "tklSaveStreamDeck", studio_deck, t + "deck-edit")
    route("post", sd + "/utkast", "tklStreamDeckDraft", studio_deck, t + "deck-edit")
    route("post", sd + "/foresla", "tklStreamDeckSuggest", studio_deck, t + "deck-suggest")
    prova_query: dict[str, JsonSchemaValue] = {
        "size": {"type": "string", "enum": [m.value for m in tkl.DeckModelId], "default": None}
    }
    route("get", sd + "/prova", "tklStreamDeckProva", t + "deck-prova", query=prova_query)
    route(
        "post",
        sd + "/prova/start",
        "tklStreamDeckProvaStart",
        t + "deck-prova",
        t + "deck-prova-ask",
    )
    route("post", sd + "/prova/stop", "tklStreamDeckProvaStop", t + "deck-prova")
    stems = [
        s
        for s in CONTRACTS
        if s.startswith(TKL_PREFIX)
        or s
        in {
            st + "reply",
            st + "event",
            st + "exit-answer",
            st + "track-answer",
            "trainmeet.station-outside-1",
            STATION_MODEL,
            "trainmeet.cad-1.drawing-read-ask",
            "trainmeet.cad-1.drawing-answers",
        }
    ]
    return (
        json.dumps(
            {
                "openapi": "3.1.0",
                "info": {"title": "TrainMeet TKL · kontrakten", "version": "1"},
                "paths": paths,
                "components": {
                    "schemas": components(stems),
                    "securitySchemes": {
                        "session": {"type": "apiKey", "in": "cookie", "name": "tkl_session"}
                    },
                },
                "security": [{"session": []}],
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n"
    )


def cad_openapi() -> str:
    """TrainMeet CAD's HTTP API (#89): the module library. The session is a cookie set by the
    login."""
    paths: dict[str, dict[str, JsonSchemaValue]] = {}
    c = "trainmeet.cad-1."

    def route(
        method: str,
        path: str,
        operation: str,
        response: str,
        request: str | None = None,
        *,
        many: bool = False,
        created: bool = False,
        query: tuple[tuple[str, JsonSchemaValue], ...] = (),
        problems: tuple[int, ...] = (),
    ) -> None:
        body = openapi_ref(c + response)
        if many:
            body = {"type": "array", "items": body}
        answer = {"description": "OK", "content": {"application/json": {"schema": body}}}
        entry: JsonSchemaValue = {
            "operationId": operation,
            "responses": {"201" if created else "200": answer},
        }
        for code in problems:
            entry["responses"][str(code)] = {
                "description": "CAD säger nej",
                "content": {"application/json": {"schema": openapi_ref(c + "problem")}},
            }
        if request:
            entry["requestBody"] = {
                "required": True,
                "content": {"application/json": {"schema": openapi_ref(c + request)}},
            }
        params = [
            {"name": part[1:-1], "in": "path", "required": True, "schema": {"type": "string"}}
            for part in path.split("/")
            if part.startswith("{")
        ]
        params += [{"name": name, "in": "query", "schema": schema} for name, schema in query]
        if params:
            entry["parameters"] = params
        paths.setdefault(path, {})[method] = entry

    a = "/api/cad/1"
    text: JsonSchemaValue = {"type": "string"}
    scale: JsonSchemaValue = {"type": "string", "enum": [s.value for s in cad.Scale]}
    read = (401, 404, 503)
    write = (401, 403, 404, 409, 422, 503)
    route("get", "/api/version", "cadVersion", "version")
    route("get", a + "/session", "cadSession", "session")
    route("delete", a + "/session", "cadLogOut", "session")
    route("get", a + "/trial/accounts", "cadTrialAccounts", "account", many=True)
    route("post", a + "/trial/login", "cadTrialLogIn", "session", "trial-login")
    route("get", a + "/libraries", "cadLibraries", "library", many=True, problems=(401, 503))
    route(
        "get",
        a + "/modules",
        "cadModules",
        "module-list",
        query=(("library", text), ("scale", scale), ("q", text)),
        problems=read,
    )
    route(
        "post", a + "/modules", "cadNewModule", "module", "new-module", created=True, problems=write
    )
    route("get", a + "/modules/{module}", "cadModule", "module", problems=read)
    route(
        "put", a + "/modules/{module}", "cadSaveModule", "module", "module-change", problems=write
    )
    route("delete", a + "/modules/{module}", "cadRemoveModule", "module-removed", problems=write)
    route(
        "get",
        a + "/modules/{module}/versions/{version}",
        "cadModuleVersion",
        "module",
        problems=read,
    )
    route(
        "get",
        a + "/modules/{module}/history",
        "cadModuleHistory",
        "module-event",
        many=True,
        problems=read,
    )
    route(
        "post",
        a + "/modules/{module}/approve",
        "cadApproveModule",
        "module",
        "module-approval",
        problems=write,
    )
    route(
        "put",
        a + "/modules/{module}/visibility",
        "cadModuleVisibility",
        "module",
        "visibility-change",
        problems=write,
    )
    route(
        "post",
        a + "/modules/{module}/share",
        "cadShareModule",
        "module-share",
        problems=(401, 403, 404, 503),
    )
    route(
        "post",
        a + "/modules/{module}/drawing",
        "cadDrawing",
        "drawing-view",
        "drawing-edit",
        problems=write,
    )
    route(
        "post",
        a + "/modules/{module}/drawing/save",
        "cadSaveDrawing",
        "module",
        "drawing-edit",
        problems=write,
    )
    route(
        "post",
        a + "/modules/{module}/drawing/approve",
        "cadApprovePlan",
        "module",
        "drawing-edit",
        problems=write,
    )
    route(
        "post",
        a + "/modules/{module}/drawing/lock",
        "cadLockMeasures",
        "lock-proposal",
        "lock-ask",
        problems=write,
    )
    route(
        "get",
        a + "/modules/{module}/checks",
        "cadChecks",
        "check-item",
        many=True,
        query=(("version", {"type": "integer"}),),
        problems=read,
    )
    route("post", a + "/smooth", "cadSmooth", "smooth-result", "smooth-ask", problems=(401, 422))
    route(
        "get",
        a + "/profiles",
        "cadProfiles",
        "profile-list",
        query=(("scale", scale),),
        problems=(401, 503),
    )
    route(
        "post",
        a + "/profiles",
        "cadNewProfile",
        "gable-profile",
        "new-profile",
        created=True,
        problems=write,
    )
    # Foto och kontroll (part c1): the photos as a form, the job, Läs av, the answers.
    photo_problems = (401, 402, 403, 404, 409, 413, 415, 422, 429, 502, 503)
    route(
        "get",
        a + "/photos/consent",
        "cadPhotoConsent",
        "photo-consent",
        query=(("module", text),),
        problems=read,
    )
    for path, operation, part in (
        ("/photos", "cadUploadPhotos", "photo-start"),
        ("/photos/{job}/questions/{key}/closeup", "cadCloseup", "photo-closeup"),
    ):
        route(
            "post",
            a + path,
            operation,
            "photo-job",
            created=path == "/photos",
            problems=photo_problems,
        )
        paths[a + path]["post"]["requestBody"] = {
            "required": True,
            "description": "The JSON in the part data, and the photos in the parts images: 1–4 "
            "of one module, or one close-up, each at most 30 MB.",
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "properties": {
                            "data": openapi_ref(c + part),
                            "images": {
                                "type": "array",
                                "items": {"type": "string", "format": "binary"},
                                "minItems": 1,
                                "maxItems": cad.MAX_PHOTOS,
                            },
                        },
                        "required": ["data", "images"],
                    }
                }
            },
        }
    route("get", a + "/photos/{job}", "cadPhotoJob", "photo-job", problems=read)
    route(
        "post",
        a + "/photos/{job}/read",
        "cadReadPhoto",
        "photo-job",
        "photo-read",
        problems=photo_problems,
    )
    route(
        "post",
        a + "/photos/{job}/orientation",
        "cadOrientPhoto",
        "photo-job",
        "photo-orientation",
        problems=write,
    )
    route(
        "post",
        a + "/photos/{job}/answers",
        "cadPhotoAnswers",
        "photo-job",
        "photo-answers",
        problems=write,
    )
    route("post", a + "/photos/{job}/recompute", "cadRecompute", "photo-job", problems=write)
    route(
        "put",
        a + "/modules/{module}/photo",
        "cadPhotoSettings",
        "module",
        "photo-settings",
        problems=(*write, 413),
    )
    route("get", a + "/storage", "cadStorage", "storage-use", problems=(401,))
    # Ladda upp ritning (part c4): Studio, through TKL, with the person's access token from ID.
    drawing_problems = (401, 402, 404, 409, 413, 415, 422, 429, 502, 503)
    route(
        "post",
        a + "/drawings",
        "cadUploadDrawing",
        "drawing-job",
        created=True,
        problems=drawing_problems,
    )
    paths[a + "/drawings"]["post"]["requestBody"] = {
        "required": True,
        "description": "The JSON in the part data, and the drawing in the part file: a PDF, an "
        "SVG, or a JPEG, PNG or WebP picture, at most 30 MB.",
        "content": {
            "multipart/form-data": {
                "schema": {
                    "type": "object",
                    "properties": {
                        "data": openapi_ref(c + "drawing-start"),
                        "file": {"type": "string", "format": "binary"},
                    },
                    "required": ["file"],
                }
            }
        },
    }
    route("get", a + "/drawings/{job}", "cadDrawingJob", "drawing-job", problems=read)
    route(
        "post",
        a + "/drawings/{job}/read",
        "cadReadDrawing",
        "drawing-job",
        "drawing-read-ask",
        problems=drawing_problems,
    )
    route(
        "post",
        a + "/drawings/{job}/answers",
        "cadDrawingAnswers",
        "drawing-job",
        "drawing-answers",
        problems=write,
    )
    route("get", a + "/drawings/{job}/underlay", "cadDrawingUnderlay", "drawing-job", problems=read)
    paths[a + "/drawings/{job}/underlay"]["get"]["responses"]["200"] = {
        "description": "The straightened drawing",
        "content": {
            "image/png": {"schema": {"type": "string", "format": "binary"}},
            "image/jpeg": {"schema": {"type": "string", "format": "binary"}},
        },
    }
    # Landskapet and Exportera (part d1).
    version_query = (("version", {"type": "integer"}),)
    route(
        "get",
        a + "/modules/{module}/landscape",
        "cadLandscape",
        "landscape",
        query=version_query,
        problems=read,
    )
    for path, operation, request in (
        ("/landscape", "cadLandscapePreview", "landscape-edit"),
        ("/landscape/make", "cadMakeLandscape", "landscape-make"),
        ("/landscape/save", "cadSaveLandscape", "landscape-edit"),
        ("/landscape/approve", "cadApproveLandscape", "landscape-edit"),
    ):
        route(
            "post",
            a + "/modules/{module}" + path,
            operation,
            "landscape",
            request,
            problems=write,
        )
    route(
        "get",
        a + "/modules/{module}/export",
        "cadModuleExport",
        "module-export",
        query=version_query,
        problems=read,
    )
    route(
        "get",
        a + "/modules/{module}/export/{version}/{file}",
        "cadExportFile",
        "module-record",
        query=(("rails", {"type": "boolean"}), ("landscape", {"type": "boolean"})),
        problems=read,
    )
    route(
        "post",
        a + "/module-files",
        "cadImportModule",
        "module",
        created=True,
        query=(
            ("kind", {"type": "string", "enum": ["trainmeet", "dxf"]}),
            ("scale", {"type": "string", "enum": [s.value for s in cad.Scale]}),
            ("name", {"type": "string", "maxLength": 80}),
        ),
        problems=(*write, 413),
    )
    upload = paths[a + "/module-files"]["post"]
    upload["parameters"][0]["required"] = True
    upload["requestBody"] = {
        "required": True,
        "content": {
            "multipart/form-data": {
                "schema": {
                    "type": "object",
                    "required": ["file"],
                    "properties": {"file": {"type": "string", "format": "binary"}},
                }
            }
        },
    }
    paths[a + "/modules/{module}/export/{version}/{file}"]["get"]["responses"]["200"] = {
        "description": "The file: " + ", ".join(cad.EXPORT_FILES),
        "content": {
            media.split(";")[0]: (
                {"schema": openapi_ref(c + "module-record")}
                if media == "application/json"
                else {"schema": openapi_ref(c + "portable-module")}
                if media == "application/vnd.trainmeet.module+json"
                else {"schema": {"type": "string"}}
            )
            for _, media in cad.EXPORT_FILES.values()
        },
    }
    # Anläggningar and Till TKL Studio (#89 del d2).
    route("get", a + "/assemblies", "cadAssemblies", "assembly-brief", many=True, problems=read)
    route(
        "post",
        a + "/assemblies",
        "cadNewAssembly",
        "assembly",
        "new-assembly",
        created=True,
        problems=write,
    )
    route("get", a + "/assemblies/{assembly}", "cadAssembly", "assembly", problems=read)
    route(
        "put",
        a + "/assemblies/{assembly}",
        "cadSaveAssembly",
        "assembly",
        "assembly-change",
        problems=write,
    )
    route(
        "delete",
        a + "/assemblies/{assembly}",
        "cadRemoveAssembly",
        "assembly-removed",
        problems=write,
    )
    # Only TrainMeet ID's own API calls these, with a token for its client (KONTO-31, ID13).
    route(
        "get",
        a + "/id/export",
        "cadExportForId",
        "export",
        query=(("person", {"type": "string", "format": "uuid"}),),
        problems=(401, 403, 404),
    )
    route(
        "post",
        a + "/id/removed",
        "cadRemovedById",
        "removed-count",
        "owners-removed",
        problems=(401, 403, 404, 422),
    )
    route(
        "get",
        a + "/assemblies/{assembly}/dxf",
        "cadAssemblyDxf",
        "assembly",
        query=(("rails", {"type": "boolean"}),),
        problems=read,
    )
    paths[a + "/assemblies/{assembly}/dxf"]["get"]["responses"]["200"] = {
        "description": "The assembly as DXF: each module from its pinned version where the "
        "joints put it (CAD-06).",
        "content": {cad.EXPORT_FILES["modul.dxf"][1]: {"schema": {"type": "string"}}},
    }
    route("get", a + "/studio", "cadStudioSources", "studio-sources", problems=(401, 503))
    route("get", a + "/studio/{kind}/{source}", "cadStudioGraph", "studio-graph", problems=read)
    route(
        "put",
        a + "/studio/{kind}/{source}/station",
        "cadStationUse",
        "studio-source",
        "station-use-ask",
        problems=(401, 404, 422, 503),
    )
    # Mätbilden i TKL:s Foto (#89 del d4): the modules' measuring images, for Studio.
    images = a + "/studio/{kind}/{source}/images"
    route("get", images, "cadStudioImages", "studio-images", problems=read)
    route(
        "get",
        images + "/{module}/{version}",
        "cadStudioImage",
        "studio-images",
        query=(("bild", {"type": "string", "format": "uuid"}),),
        problems=(*read, 409),
    )
    paths[images + "/{module}/{version}"]["get"]["responses"]["200"] = {
        "description": "The module's measuring image, JPEG at 1 px per mm.",
        "content": {cad.STUDIO_IMAGE_TYPE: {"schema": {"type": "string", "format": "binary"}}},
    }
    # The meet's assembly to the Hub's import (#89 del d3, CAD-11, CAD-12).
    route(
        "get",
        a + "/meet/assemblies",
        "cadMeetAssemblies",
        "assembly-brief",
        many=True,
        problems=(401, 503),
    )
    route(
        "get",
        a + "/meet/assemblies/{assembly}",
        "cadMeetAssembly",
        "meet-assembly",
        problems=(401, 404, 422, 503),
    )
    # CAD i mobilen (#90): the computer's QR code, and the phone's own session, which the
    # code gives and which reaches only the mobile flow's addresses (cad/mobile.py).
    mb = a + "/mobile"
    route(
        "post",
        mb + "/handoffs",
        "cadMobileHandoff",
        "mobile-handoff",
        "mobile-start",
        created=True,
        problems=(401, 403, 404, 429, 503),
    )
    route("get", mb + "/handoffs/{handoff}", "cadMobileStatus", "mobile-handoff", problems=read)
    route("delete", mb + "/handoffs/{handoff}", "cadMobileCancel", "mobile-handoff", problems=read)
    route(
        "post",
        mb + "/exchange",
        "cadMobileExchange",
        "mobile-flow",
        "mobile-exchange",
        problems=(401, 422, 429),
    )
    route("get", mb + "/flow", "cadMobileFlow", "mobile-flow", problems=(401,))
    route(
        "put",
        mb + "/flow",
        "cadMobileProgress",
        "mobile-flow",
        "mobile-progress",
        problems=(401, 404, 422),
    )
    route("delete", mb + "/flow", "cadMobileEnd", "mobile-flow", problems=(401,))
    # Import från AnyRail (#91): the file stays in CAD, read with the measures given.
    ar = a + "/anyrail"
    anyrail_problems = (401, 413, 422, 503)
    route("post", ar, "cadAnyRailUpload", "anyrail-import", created=True, problems=anyrail_problems)
    paths[ar]["post"]["requestBody"] = {
        "required": True,
        "description": "The JSON in the part data, and AnyRail's own file (.any) or its XML "
        "export in the part file, or a ZIP with one of them, at most 20 MB.",
        "content": {
            "multipart/form-data": {
                "schema": {
                    "type": "object",
                    "properties": {
                        "data": openapi_ref(c + "anyrail-start"),
                        "file": {"type": "string", "format": "binary"},
                    },
                    "required": ["file"],
                }
            }
        },
    }
    route("get", ar + "/{import}", "cadAnyRailImport", "anyrail-import", problems=read)
    route(
        "put",
        ar + "/{import}",
        "cadAnyRailSettings",
        "anyrail-import",
        "anyrail-settings",
        problems=(401, 404, 409, 422),
    )
    route(
        "post",
        ar + "/{import}/create",
        "cadAnyRailCreate",
        "anyrail-created",
        "anyrail-create",
        problems=write,
    )
    route("get", ar + "/{import}/files/{name}", "cadAnyRailFile", "anyrail-import", problems=read)
    paths[ar + "/{import}/files/{name}"]["get"]["responses"]["200"] = {
        "description": "The export: anlaggning.dxf, modul-<key>.dxf, gavelprofiler.csv or "
        "vaxlar.csv.",
        "content": {
            "application/dxf": {"schema": {"type": "string", "format": "binary"}},
            "text/csv": {"schema": {"type": "string"}},
        },
    }
    paths[mb + "/exchange"]["post"]["security"] = []
    for method in ("get", "put", "delete"):
        paths[mb + "/flow"][method]["security"] = [{"phone": []}]
    # Studio's server calls these with the person's access token for TKL from ID (TKL18).
    for path, methods in paths.items():
        if path.startswith((a + "/drawings", a + "/studio")):
            for entry in methods.values():
                entry["security"] = [{"id": []}, {"session": []}]
    # The cloud hub's Planering calls these with the planner's access token for hub from ID.
    for path, methods in paths.items():
        if path.startswith(a + "/meet/"):
            for entry in methods.values():
                entry["security"] = [{"id": []}]
    return (
        json.dumps(
            {
                "openapi": "3.1.0",
                "info": {"title": "TrainMeet CAD · kontrakten", "version": "1"},
                "paths": paths,
                "components": {
                    "schemas": components([s for s in CONTRACTS if s.startswith(CAD_PREFIX)]),
                    "securitySchemes": {
                        "session": {"type": "apiKey", "in": "cookie", "name": "cad_session"},
                        "phone": {"type": "apiKey", "in": "cookie", "name": "cad_mobil"},
                        "id": {"type": "http", "scheme": "bearer", "bearerFormat": "JWT"},
                    },
                },
                "security": [{"session": []}],
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n"
    )


OPENAPI_FILES = {
    OPENAPI: openapi,
    CATALOG_OPENAPI: catalog_openapi,
    ID_OPENAPI: id_openapi,
    TKL_OPENAPI: tkl_openapi,
    CAD_OPENAPI: cad_openapi,
}


def main(argv: list[str]) -> int:
    check = "--check" in argv[1:]
    expected = {filename(stem): render(stem, model) for stem, model in CONTRACTS.items()}
    if check:
        present = {p.name for p in SCHEMA_DIR.glob("*.schema.json")}
        stale = sorted(
            name
            for name, text in expected.items()
            if name not in present or (SCHEMA_DIR / name).read_text(encoding="utf-8") != text
        )
        extra = sorted(present - set(expected))
        for path, write in OPENAPI_FILES.items():
            if not path.exists() or path.read_text(encoding="utf-8") != write():
                stale.append(path.name)
        if stale or extra:
            print("Inaktuella scheman: " + ", ".join(stale + extra), file=sys.stderr)
            print("Kör: uv run python -m contracts.generate", file=sys.stderr)
            return 1
        return 0
    SCHEMA_DIR.mkdir(exist_ok=True)
    for old in SCHEMA_DIR.glob("*.schema.json"):
        if old.name not in expected:
            old.unlink()
    for name, text in expected.items():
        (SCHEMA_DIR / name).write_text(text, encoding="utf-8")
    for path, write in OPENAPI_FILES.items():
        path.write_text(write(), encoding="utf-8")
    print(f"Skrev {len(expected)} scheman i contracts/schemas/")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
