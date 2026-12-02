declare module 'virtual:doctip/config' {
  import type { DoctipClientConfig } from '../browser/init';
  const config: DoctipClientConfig;
  export default config;
}

declare module '*.css?inline' {
  const css: string;
  export default css;
}
