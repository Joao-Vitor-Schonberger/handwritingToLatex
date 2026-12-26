# lib

## Overview

Pure frontend utility libraries shared across InkMD features. Contains no direct source files; currently groups the ink stroke palette, outline geometry, and theme-adaptive SVG serialization library under `svg-exporter`.

## Subdirectories & Boundaries

- svg-exporter: [./svg-exporter/README.md](./svg-exporter/README.md) - Pure TypeScript ink palette resolution (`resolveStrokeCanvasColor`, `resolveStrokeSvgFill`), `perfect-freehand` stroke outline and SVG path data conversion (`normalizeStrokePressure`, `getPerfectFreehandOptions`, `getPerfectFreehandOutline`, `outlineToSvgPathData`), and theme-adaptive SVG serialization (`strokesToAdaptiveSvg`).
