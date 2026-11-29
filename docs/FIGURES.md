# Article figures

On publication, the worker can look up a canonical article title in the English Wikipedia page-images API. It follows topic redirects and skips disambiguation pages. A lead thumbnail hosted on Commons must match the corresponding Commons file record. The illustration is separate from textual research citations. The worker sends Wikimedia the article title for this lookup.

The worker accepts Commons raster thumbnails with explicit public-domain, CC0, CC BY or CC BY-SA metadata and identifiable creator or attribution details. It checks the file page, license name and link, host, content type, byte limits and dimensions. The reader credits the creator, links to the source file and license, and displays the Commons thumbnail with its original aspect ratio. The exact attribution and source travel with the edition. [MediaWiki image information](https://www.mediawiki.org/wiki/API:Imageinfo) · [Wikimedia reuse guidance](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia)

A lookup has a ten-second shared network deadline and accepts at most a three-megabyte PNG or JPEG. The worker stores each verified image under `DATA_DIR/figures` using a SHA-256 filename. Include the figures directory in a library backup alongside the database and covers. If a lookup fails, the edition can publish with text and its existing cover.
