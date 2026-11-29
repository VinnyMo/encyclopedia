# Design

The empty collection opens with the Encyclopedia wordmark and a single question field. The owner menu holds usage and sign-out. The shelf appears as soon as editorial work exists or a volume is available. The browser stores theme and shelf/list preferences locally. Fonts are bundled with the app.

Instrument Serif sets the wordmark, cover titles and reading headings. DM Sans sets interactive controls and metadata. Georgia sets long passages in a column capped near 70 characters. The dark theme pairs charcoal and ivory with dull brass. The light theme uses warm paper and dark olive ink.

Volumes take their sequence and binding color from their permanent database IDs. Cloth grain, board edges, foil rules and a blind-stamped fallback are drawn in CSS. A spine and cover share a 3D transform and rotate about the fore edge. Activating the same volume again or pressing Escape returns it to the shelf. The list offers ordinary links, and reduced-motion mode removes the transition.

The shelf retains chronological grouping and paginates on the server. Each visible row contains at most twelve spines and scrolls sideways on narrow screens. The reader pairs a collapsible contents column with the article and its library cover. On phones the cover becomes a compact plate above the title. Related topics require an explicit research action. Citations link directly to their sources, whose metadata remains readable below the article.

## Editorial progress and reader actions

One activity is displayed at a time. Topic, Research, Draft, Review and Publish are stable milestones. The current task, checked source count, repeated passes and elapsed stage time come from the saved job. Supplementary research can run after the first draft while editorial approval remains outstanding. A selector exposes parallel cover work and other jobs. The progress line measures milestones; elapsed time measures the current stage.

Update article appears below the reader title and beside the selected book's reading action. Eligible editions can display a locally stored documentary figure below the introduction, with creator, source and license credit.

For a running provider stage, the activity line can also show the median duration of recent settled calls to the same model and stage. It requires observations from at least three other jobs and uses at most 24 calls. This timing is stage-specific and does not predict how many editorial passes remain.
