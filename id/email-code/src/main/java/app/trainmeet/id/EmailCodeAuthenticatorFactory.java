package app.trainmeet.id;

import java.util.List;
import org.keycloak.Config;
import org.keycloak.authentication.Authenticator;
import org.keycloak.authentication.AuthenticatorFactory;
import org.keycloak.models.AuthenticationExecutionModel;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;
import org.keycloak.models.utils.PostMigrationEvent;
import org.keycloak.provider.ProviderConfigProperty;

/** Registers the code to the email with Keycloak. Used in the realm's login flow (id/realm). */
public class EmailCodeAuthenticatorFactory implements AuthenticatorFactory {
    public static final String ID = "trainmeet-email-code";

    @Override
    public String getId() {
        return ID;
    }

    @Override
    public String getDisplayType() {
        return "TrainMeet: kod till e-posten";
    }

    @Override
    public String getReferenceCategory() {
        return "email-code";
    }

    @Override
    public boolean isConfigurable() {
        return false;
    }

    @Override
    public AuthenticationExecutionModel.Requirement[] getRequirementChoices() {
        return new AuthenticationExecutionModel.Requirement[] {
            AuthenticationExecutionModel.Requirement.REQUIRED,
            AuthenticationExecutionModel.Requirement.ALTERNATIVE,
            AuthenticationExecutionModel.Requirement.DISABLED
        };
    }

    @Override
    public boolean isUserSetupAllowed() {
        return false;
    }

    @Override
    public String getHelpText() {
        return "Logga in eller skapa konto med en kod till e-posten, utan lösenord (ID5).";
    }

    @Override
    public List<ProviderConfigProperty> getConfigProperties() {
        return List.of();
    }

    @Override
    public Authenticator create(KeycloakSession session) {
        return new EmailCodeAuthenticator(session);
    }

    @Override
    public void init(Config.Scope config) {}

    /**
     * Brings an existing realm up to date when Keycloak has started (RealmUpdates), and lets its
     * mail server follow the environment (MailServer).
     */
    @Override
    public void postInit(KeycloakSessionFactory factory) {
        factory.register(event -> {
            if (event instanceof PostMigrationEvent) {
                RealmUpdates.apply(factory);
                MailServer.apply(factory);
            }
        });
    }

    @Override
    public void close() {}
}
