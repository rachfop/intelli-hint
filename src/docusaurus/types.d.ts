/**
 * The packed names JSON and the runtime config (infoUrl, preferPrefixes,
 * languages) are written by the plugin at site-config time and injected as
 * the aliased modules `doctip/data` and `doctip/config`. Declared for
 * tsc; resolved by the site's bundler.
 */
declare module 'doctip/data' {
  const data: {
    tree: Record<string, string[]>;
    bases?: Record<string, string[]>;
    version?: string;
  };
  export default data;
}

declare module 'doctip/config' {
  const config: {
    infoUrl: string;
    preferPrefixes: string[];
    languages: string[];
    exclude: string[];
  };
  export default config;
}

// tsc emits CJS; `require` is Node's, not ESModule interop.
declare function require(id: string): unknown;
declare namespace require {
  function resolve(id: string, opts?: { paths?: string[] }): string;
}

/** The package's own stylesheet export; the site's bundler loads it. */
declare module 'doctip/styles';
