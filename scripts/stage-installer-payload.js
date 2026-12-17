// Copies the built Vertex app (dist/win-unpacked) into installer/payload
// so the custom installer can bundle it.
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, '..', 'dist', 'win-unpacked');
const dst = path.join(__dirname, '..', 'installer', 'payload');
if (!fs.existsSync(path.join(src, 'Vertex.exe'))) {
  console.error('dist/win-unpacked/Vertex.exe not found. Run: npx electron-builder --win dir');
  process.exit(1);
}
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
console.log('Payload staged:', dst);
