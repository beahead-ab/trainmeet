package app.trainmeet.id;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Set;
import org.junit.jupiter.api.Test;

class HubAddressTest {
    private static final String OLD = "https://test.hub.trainmeet.app";
    private static final String NEW = "https://hub.trainmeet.se";
    private static final String CALLBACK = "/api/hub/id/callback";

    private static boolean move(String from, String to) {
        return RealmUpdates.movesHub(to, Set.of(from + CALLBACK), Set.of(from), from + "/*");
    }

    @Test
    void switchesOnceAndCanBeRolledBack() {
        assertTrue(move(OLD, NEW));
        assertTrue(move(NEW, OLD));
        assertFalse(move(OLD, OLD));
        assertFalse(move(NEW, NEW));
    }

    @Test
    void leavesOtherClientsAndCustomSettingsUntouched() {
        assertFalse(move("http://localhost:8003", NEW));
        assertFalse(move(OLD, "https://hub.trainmeet.se.example.org"));
        assertFalse(RealmUpdates.movesHub(NEW, Set.of(OLD + "/*"), Set.of(OLD), OLD + "/*"));
        assertFalse(RealmUpdates.movesHub(NEW, Set.of(OLD + CALLBACK), Set.of(OLD, NEW), OLD + "/*"));
        assertFalse(RealmUpdates.movesHub(NEW, Set.of(OLD + CALLBACK), Set.of(OLD), null));
    }
}
