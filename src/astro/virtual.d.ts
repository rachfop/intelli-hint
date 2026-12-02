declare module 'virtual:quick-ref/config' {
  import type { QuickRefClientConfig } from '../browser/init';
  const config: QuickRefClientConfig;
  export default config;
}

declare module '*.css?inline' {
  const css: string;
  export default css;
}
