// The small icons on the ways in and the buttons (bilderna ny-modul and tomt): lines in the text's
// colour, hidden for screen readers since a word always stands beside them.
const PATHS = {
  kamera: "M4 8h3l2-3h6l2 3h3v11H4zM12 10a3.2 3.2 0 1 0 0 6.4a3.2 3.2 0 0 0 0-6.4",
  upp: "M12 15V4M7.5 8.5L12 4l4.5 4.5M4 20h16",
  skiss: "M3 19c7 0 9-14 18-14M3 13l5-2",
  matt: "M3.5 16.5l13-13 4 4-13 13zM8 12l2 2M11 9l2 2M14 6l2 2",
};

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="cad-ikon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
