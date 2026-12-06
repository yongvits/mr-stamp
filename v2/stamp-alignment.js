import {Matrix4} from './vendor/three.js';

// The two Spark clips for Sausage Cat come from rigs with opposite axes.
// Normalize both to marker space: +Z above the print, -X facing left.
// Keep Roasted Pork's authored transform and do not suppress either motion.
export function stampAlignment(id, clip) {
 if (id !== 'cat') return new Matrix4();
 if (clip === 'Still') return new Matrix4().set(
  0,-1,0,0,  0,0,1,0,  -1,0,0,.004,  0,0,0,1
 );
 return new Matrix4().set(
  0,1,0,0,  0,0,1,0,   1,0,0,.004,  0,0,0,1
 );
}
