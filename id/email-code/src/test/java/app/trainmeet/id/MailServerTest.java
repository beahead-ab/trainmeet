package app.trainmeet.id;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.util.Map;
import org.junit.jupiter.api.Test;

class MailServerTest {
    /** What the realm got from the file the first time, in the test environment. */
    private static final Map<String, String> FIRST = Map.of(
            "host", "smtp.gammal.example", "port", "465", "from", "konto@trainmeet.se",
            "fromDisplayName", "TrainMeet", "ssl", "true", "starttls", "false", "auth", "true",
            "user", "gammal-anvandare", "password", MailServer.PASSWORD);

    @Test
    void anotherMailServiceInTheEnvironmentReplacesTheOneTheRealmGotFirst() {
        Map<String, String> env = Map.of(
                "ID_SMTP_HOST", " smtp.ny.example ", "ID_SMTP_PORT", "587", "ID_SMTP_SSL", "false",
                "ID_SMTP_STARTTLS", "true", "ID_SMTP_USER", "ny-anvandare",
                "ID_SMTP_FROM", "konto@trainmeet.se");
        Map<String, String> next = MailServer.fromEnvironment(env, FIRST);
        assertEquals("smtp.ny.example", next.get("host"));
        assertEquals("587", next.get("port"));
        assertEquals("false", next.get("ssl"));
        assertEquals("true", next.get("starttls"));
        assertEquals("ny-anvandare", next.get("user"));
        assertEquals("TrainMeet", next.get("fromDisplayName"));
        // The password stays in the vault: the realm only names it.
        assertEquals("${vault.smtp-password}", next.get("password"));
        assertNull(MailServer.fromEnvironment(env, next), "nothing changes the next time");
    }

    @Test
    void theDefaultsAreThoseOfIdsApi() {
        Map<String, String> next = MailServer.fromEnvironment(Map.of("ID_SMTP_HOST", "smtp.ny.example"), Map.of());
        assertEquals("465", next.get("port"));
        assertEquals("true", next.get("ssl"));
        assertEquals("false", next.get("starttls"));
        assertEquals("true", next.get("auth"));
        assertEquals("konto@trainmeet.se", next.get("from"));
        assertEquals("true", MailServer.fromEnvironment(
                Map.of("ID_SMTP_HOST", "h", "ID_SMTP_STARTTLS", "on"), Map.of()).get("starttls"));
    }

    @Test
    void withoutAHostTheRealmKeepsItsMailServer() {
        assertNull(MailServer.fromEnvironment(Map.of(), FIRST));
        assertNull(MailServer.fromEnvironment(Map.of("ID_SMTP_HOST", "  "), FIRST));
    }

    @Test
    void withoutLoginNoUserOrPasswordIsKept() {
        Map<String, String> next = MailServer.fromEnvironment(
                Map.of("ID_SMTP_HOST", "relay.example", "ID_SMTP_PORT", "25", "ID_SMTP_SSL", "false",
                        "ID_SMTP_AUTH", "false"), FIRST);
        assertEquals("false", next.get("auth"));
        assertFalse(next.containsKey("user"));
        assertFalse(next.containsKey("password"));
    }

    @Test
    void aPortThatIsNotANumberIsRefused() {
        assertThrows(IllegalArgumentException.class,
                () -> MailServer.fromEnvironment(Map.of("ID_SMTP_HOST", "h", "ID_SMTP_PORT", "smtp"), FIRST));
    }
}
