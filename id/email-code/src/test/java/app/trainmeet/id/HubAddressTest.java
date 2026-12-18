package app.trainmeet.id;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Set;
import org.junit.jupiter.api.Test;

class HubAddressTest {
    @Test
    void movesAllFiveClientsOnceAndOnlyToTheirOwnDomain() {
        assertEquals(5, RealmUpdates.HOSTED.size());
        for (var app : RealmUpdates.HOSTED) {
            String old = "https://test." + app.id() + ".trainmeet.app";
            String next = "https://" + app.id() + ".trainmeet.se";
            var redirects = app.callbacks(old);
            assertTrue(app.moves(next, redirects, Set.of(old), old + "/*"));
            assertFalse(app.moves(next, app.callbacks(next), Set.of(next), next + "/*"));
            assertFalse(app.moves(old, app.callbacks(next), Set.of(next), next + "/*"));
            assertFalse(app.moves(next + ".example.org", redirects, Set.of(old), old + "/*"));
            assertFalse(app.moves(next, Set.of(old + "/*"), Set.of(old), old + "/*"));
            assertFalse(app.moves(next, redirects, Set.of(old, next), old + "/*"));
            assertFalse(app.moves(next, redirects, Set.of(old), null));
            assertFalse(app.moves(next, redirects, Set.of(old), "https://local.example.org/*"));
            assertFalse(app.moves(next, app.callbacks("http://localhost:8003"),
                    Set.of("http://localhost:8003"), "http://localhost:8003/*"));
        }
    }

    @Test
    void tklKeepsBothLocalRedirectsAndNoOldInternetAddress() {
        var tkl = RealmUpdates.HOSTED.stream().filter(app -> app.id().equals("tkl"))
                .findFirst().orElseThrow();
        assertEquals(Set.of("http://localhost:8090/api/tkl/1/id/callback",
                "http://127.0.0.1:8090/api/tkl/1/id/callback",
                "https://tkl.trainmeet.se/api/tkl/1/id/callback"), tkl.callbacks(tkl.address()));
        String old = "https://test.tkl.trainmeet.app";
        assertFalse(tkl.moves(tkl.address(), Set.of(old + tkl.callback()), Set.of(old), old + "/*"));
    }
}
