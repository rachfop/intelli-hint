declare module 'virtual:doc-intelli-hint/config' {
  import type { DocIntelliHintClientConfig } from '../browser/init';
  const config: DocIntelliHintClientConfig;
  export default config;
}

declare module '*.css?inline' {
  const css: string;
  export default css;
}
