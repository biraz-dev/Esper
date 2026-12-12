# Model credits

## Suzanne

Blender's Suzanne monkey head, supplied by Norbert Nopper / UX3D (2017) for
Khronos glTF testing. **CC0 1.0 Universal**, see [CC0-1.0.txt](CC0-1.0.txt).

- Model and license metadata: https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Suzanne
- Source geometry: https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/Suzanne/glTF/Suzanne.bin
- Source SHA-256: `b85c2727aa41318e00673d8892f5879d46fb6e476e280f28ee1febd07602b6b8`

`suzanne.bin` here contains only the source model's positions and normals,
interleaved as little-endian float32 xyz position + xyz normal per vertex.
The source's triangle indices were sequential (0 through 11807), so no index
buffer is needed. Source materials, UVs, and tangents are omitted. The app centers
and uniformly scales the mesh at runtime. No original shading/textures are used.

