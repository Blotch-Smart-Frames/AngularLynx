import fs from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';

/**
 * The files a tsconfig lists, through its `files`, `include` and `exclude`,
 * for the scans of the project's sources (lynx-diagnostics.ts). An empty list
 * when the tsconfig can't be parsed: the scans then report nothing, and
 * Angular's own compile reports the broken tsconfig.
 */
export const readProjectFileNames = (tsconfig: string): string[] => {
  try {
    const configFile = ts.readConfigFile(tsconfig, (p) =>
      fs.readFileSync(p, 'utf-8'),
    );
    return ts.parseJsonConfigFileContent(
      configFile.config,
      ts.sys,
      path.dirname(tsconfig),
    ).fileNames;
  } catch {
    return [];
  }
};
