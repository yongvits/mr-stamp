# MR Stamp WebAR
A two-marker, single-camera WebAR build converted from the original Spark AR project.
- **Sausage Cat**: Still / Dance. **Roasted Pork**: Still / Run.
- Each target has an independent tracking pose and holds its own animation state.
- The Preview page rotates and zooms both textured 3D characters without the camera.
- Scan the two original stamp images in `web/assets/`. Each character animates automatically after acquisition. Tap its mesh to open Mushroom Studio.

## Run
Unzip. From this directory, run `python3 -m http.server 8000 -d web`.
Open `http://localhost:8000/preview.html` for the 3D preview, or the site root for the scanner.
Use HTTPS when hosting for access from an iPhone. Preserve the folder layout when hosting.

## GitHub release layout
The baseline archive supplies the models, textures and runtime. The `v2/` files replace the baseline's `web/stamp.js` and add `web/stamp-alignment.js` before deployment. The originals are not part of the repository.
