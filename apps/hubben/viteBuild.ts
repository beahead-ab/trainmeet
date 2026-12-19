export const hubBuild = {
  outDir: "dist", emptyOutDir: true, sourcemap: false,
  // A change to a page in Drift or Planering should not invalidate the cached React runtime.
  // Keep it local and preloaded, also on the Pi without an internet connection.
  rolldownOptions: {
    output: {
      codeSplitting: {
        groups: [{ name: "react", test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ }],
      },
    },
  },
};
