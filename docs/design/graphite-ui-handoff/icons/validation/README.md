# Package checks

Run `node validation/validate.mjs` with Node 24+ for mapping coverage, backward compatibility, safe accessible labels and catalog script syntax.

Run `python3 validation/validate-vectors.py` with PyMuPDF and Pillow for both SVG variants, sprite symbol uniqueness and painted bounds.

The generated result files record the completed checks. Browser interaction and integration in Esper must be checked on the integration branch.
