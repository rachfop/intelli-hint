declare module 'virtual:intelli-hint/config' {
  import type { IntelliHintClientConfig } from '../browser/init';
  const config: IntelliHintClientConfig;
  export default config;
}

declare module '*.css?inline' {
  const css: string;
  export default css;
}
