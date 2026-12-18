/** Keep private installations separate from the public app switcher. */
type HostedApp = "hub" | "tkl" | "id" | "cad" | "catalog";

export function hostedLinks(host: string) {
  const hosted = /^(hub|tkl|id|cad|catalog)\.trainmeet\.se(:443)?$/i.test(host);
  const development = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  return (app: HostedApp) => hosted || development ? `https://${app}.trainmeet.se` : undefined;
}
