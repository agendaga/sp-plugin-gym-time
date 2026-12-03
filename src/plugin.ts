import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';

declare global {
  var PluginAPI: PluginAPIType;
}

export const PluginAPI: PluginAPIType = globalThis.PluginAPI;

export function snack(
  msg: string,
  type: 'SUCCESS' | 'ERROR' | 'WARNING' | 'INFO' = 'INFO',
): void {
  PluginAPI.showSnack({ msg, type });
}
