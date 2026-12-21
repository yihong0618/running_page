/// <reference types="vite/client" />

declare module '@config' {
  const config: Record<string, unknown>;
  export default config;
}

declare module '*.yml' {
  const content: Record<string, unknown>;
  export default content;
}

declare module '*.svg' {
  import type { FC, SVGProps } from 'react';
  export const ReactComponent: FC<SVGProps<SVGSVGElement>>;
  export default ReactComponent;
}

declare module 'virtual:activities-split' {
  export const metaUrl: string;
  export const polylinesUrl: string;
}

declare module 'virtual:china-provinces-paths' {
  export interface SimplifiedProvincePath {
    name: string;
    adcode: number;
    path: string;
    tiny: boolean;
  }
  const paths: SimplifiedProvincePath[];
  export default paths;
}
