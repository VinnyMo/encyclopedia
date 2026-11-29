# Design

The empty collection opens with the Encyclopedia wordmark and a single question field. The owner menu holds usage and sign-out. The shelf appears as soon as editorial work exists or a volume is available. The browser stores theme and shelf/list preferences locally. Fonts are bundled with the app.

Instrument Serif sets the wordmark, cover titles and reading headings. DM Sans sets interactive controls and metadata. Georgia sets long passages in a column capped near 70 characters. The dark theme pairs charcoal and ivory with dull brass. The light theme uses warm paper and dark olive ink.

Volumes take their sequence and binding color from their permanent database IDs. Cloth grain, board edges, foil rules and a blind-stamped fallback are drawn in CSS. A spine and cover share a 3D transform and rotate about the fore edge. Activating the same volume again or pressing Escape returns it to the shelf. The list offers ordinary links, and reduced-motion mode removes the transition.

The shelf retains chronological grouping and paginates on the server. Each visible row contains at most twelve spines and scrolls sideways on narrow screens. The reader pairs a collapsible contents column with the article and its library cover. On phones the cover becomes a compact plate above the title. Related topics require an explicit research action. Citations link directly to their sources, whose metadata remains readable below the article.
