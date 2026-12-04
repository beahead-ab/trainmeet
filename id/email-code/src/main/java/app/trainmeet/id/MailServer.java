package app.trainmeet.id;

import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import org.jboss.logging.Logger;
import org.keycloak.models.KeycloakSessionFactory;
import org.keycloak.models.RealmModel;
import org.keycloak.models.utils.KeycloakModelUtils;

/**
 * The realm's mail server follows the environment (ID_SMTP_*) every time Keycloak starts.
 *
 * <p>Keycloak reads the realm file only the first time, and keeps the mail server it found in
 * the environment then. Without this, a new mail service, or the database moved to another
 * platform, would still send the codes to the old server, while ID's API, which reads the same
 * variables, sends to the new one. The variables and their defaults are ID's API's
 * (id/settings.py). The password is never stored in the realm: it keeps
 * ${vault.smtp-password}, which Keycloak reads from its vault when it sends. Without
 * ID_SMTP_HOST the realm keeps the mail server it has.
 */
final class MailServer {
    private static final Logger LOG = Logger.getLogger(MailServer.class);

    static final String PASSWORD = "${vault.smtp-password}";

    private MailServer() {}

    /** The mail server the environment asks for, or null when the realm already has it. */
    static Map<String, String> fromEnvironment(Map<String, String> env, Map<String, String> current) {
        String host = value(env, "ID_SMTP_HOST", "");
        if (host.isEmpty()) {
            return null;
        }
        String port = value(env, "ID_SMTP_PORT", "465");
        if (!port.matches("\\d{1,5}")) {
            throw new IllegalArgumentException("ID_SMTP_PORT ska vara ett tal.");
        }
        Map<String, String> next = new LinkedHashMap<>(current == null ? Map.of() : current);
        next.put("host", host);
        next.put("port", port);
        next.put("from", value(env, "ID_SMTP_FROM", "konto@trainmeet.se"));
        next.putIfAbsent("fromDisplayName", "TrainMeet");
        next.put("ssl", on(env, "ID_SMTP_SSL", true));
        next.put("starttls", on(env, "ID_SMTP_STARTTLS", false));
        String auth = on(env, "ID_SMTP_AUTH", true);
        next.put("auth", auth);
        if (auth.equals("true")) {
            next.put("user", value(env, "ID_SMTP_USER", ""));
            next.put("password", PASSWORD);
        } else {
            next.remove("user");
            next.remove("password");
        }
        return next.equals(current) ? null : next;
    }

    /** Sets the realm's mail server from the environment, in a transaction of its own. */
    static void apply(KeycloakSessionFactory factory) {
        try {
            boolean changed = KeycloakModelUtils.runJobInTransactionWithResult(factory, session -> {
                RealmModel realm = session.realms().getRealmByName(RealmUpdates.REALM);
                if (realm == null) {
                    return false;
                }
                Map<String, String> next = fromEnvironment(System.getenv(), realm.getSmtpConfig());
                if (next == null) {
                    return false;
                }
                realm.setSmtpConfig(next);
                return true;
            });
            if (changed) {
                LOG.infof("Realmen %s skickar nu mejl genom mejlservern i ID_SMTP_*.", RealmUpdates.REALM);
            }
        } catch (RuntimeException e) {
            // Keycloak still starts; the codes go through the mail server the realm had.
            LOG.errorf("Mejlservern i ID_SMTP_* gick inte att lägga i realmen %s: %s",
                    RealmUpdates.REALM, e.getMessage());
        }
    }

    private static String value(Map<String, String> env, String name, String fallback) {
        String value = env.get(name);
        return value == null || value.isBlank() ? fallback : value.strip();
    }

    /** As id/settings.py: true, on, 1 or yes; empty is the default; anything else is false. */
    private static String on(Map<String, String> env, String name, boolean fallback) {
        String value = value(env, name, "").toLowerCase(Locale.ROOT);
        if (value.isEmpty()) {
            return Boolean.toString(fallback);
        }
        return Boolean.toString(value.equals("true") || value.equals("on") || value.equals("1") || value.equals("yes"));
    }
}
