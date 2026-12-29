# Changelog

## [Unreleased]

## [0.1.0] - 2026-12-30

### Features

- **Elements**
  - `createScene3DElement` draws 3D scenes with primitives, VRM figures and GLB models as custom elements of `@paplico/core`.
  - `connectScene3DPerspectiveGuides` shows the vanishing points of the selected scene as perspective guides.
- **Tools**
  - `Scene3DTool` adds and edits scenes. Its `state` holds the selected node and the camera of the scene editor.
  - A click with `Scene3DTool` selects a scene, and its camera is moved on the canvas. A double click opens the scene editor, whose camera leaves that of the scene alone. A double click beside every object closes it.
  - The scene editor shows the world axes and a grid of one meter on the floor, which fade with the distance.
  - `Scene3DTool` shows a view ball and buttons that pan, dolly and frame the scene.
  - A camera drag with a mouse goes on past the edge of the screen.
  - `Scene3DTool.setCameraPosition()` and `setCameraFov()` set the place and the field of view of the camera.

### Fixes

- **Elements**
  - Fix a white fringe around the objects of the flat view.
  - Fix shadows on the ground showing through the objects in front of them in the lineart view.
  - Fix lines of the lineart view being jagged, and thicker along the sides of round objects.
