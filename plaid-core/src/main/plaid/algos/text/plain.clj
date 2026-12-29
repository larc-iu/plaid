(ns plaid.algos.text.plain
  "What a change, read as gaps, does to the tokens over a text: the plain
  rule (`apply-plain-gaps`), the rows that follow the sentences, a word a
  typed space splits, and the roles a layer's shape gives it in a save
  (`layer-roles`)."
  (:require [plaid.algos.text.chars :refer [ignored-rule line-break? punct? punct-only? space?]]
            [plaid.algos.text.index :refer [upper-bound]]
            [plaid.algos.text.ops :refer [apply-text-edits gap-ops]]
            [plaid.util.codepoint :as cp]))

;; ---------------------------------------------------------------------------
;; Plain edits
;;
;; Every token layer takes a text edit the plain way, the one rule set of a
;; body save, by fixed rules and never by a guess at what was meant (R42):
;; an edit inside a token, or touching its edge with no whitespace between,
;; grows or shrinks the token, and nothing else happens to it. A gap that
;; both deletes and types is a delete and an insert at the same place. A
;; token is never split by a typed space nor joined to its neighbour by a
;; deleted one, unless a layer of the text sets `splitOnSpace`, which does
;; both to its words (`split-spaced-words`, `join-parted-words`). It is never
;; folded onto another word, and loses nothing hanging off it. A word goes
;; when none of its letters is left. A word can hold a space (a FLEx
;; phrase), and its analysis is the app's business, not the core's.

(defn typed-to-next?
  "Whether text `v` (code points) inserted at `a` in `o` goes to the token of
  a partition beginning there (see `apply-plain-gaps`): typed past whitespace
  on the next letter's line, or right after punctuation (see `punct?`,
  `letter-like` as there) with no whitespace, and holding no line break."
  [^ints o a ^ints v letter-like]
  (let [n (alength o)]
    (boolean
     (and (pos? a) (< a n)
          (not-any? line-break? v)
          (if (space? (aget o (dec a)))
            (loop [x a] (cond (>= x n) false
                              (not (space? (aget o x))) true
                              (line-break? (aget o x)) false
                              :else (recur (inc x))))
            (and (not (space? (aget o a))) (punct? (or letter-like #{}) (aget o (dec a)))))))))

(defn gaps-body
  [^String old gaps]
  (let [^ints o (.toArray (.codePoints old))
        sb (StringBuilder.)
        copy! (fn [from to] (loop [i from] (when (< i to) (.appendCodePoint sb (aget o i)) (recur (inc i)))))]
    (loop [gaps gaps at 0]
      (if-let [{:keys [start end value]} (first gaps)]
        (do (copy! at start)
            (.append sb ^String value)
            (recur (rest gaps) end))
        (copy! at (alength o))))
    (str sb)))

(defn- pin-points-to-edges
  "`points` (zero-width tokens as a text edit left them) with each one that a
  token of its own layer now holds strictly inside, though the point stood
  outside it (at its edge, or apart from it: a segment that follows its
  sentence can take the whitespace and text before a point), moved to that
  token's edge on the side it stood: its end when it stood at or after the
  end, its begin when at or before the begin. A point inside a token the
  save makes (`made`, a part of a word a typed space split, which stood
  nowhere before) goes to that token's nearer edge, its end on a tie."
  [old-tokens kept made points]
  (let [was (into {} (map (juxt :token/id identity)) old-tokens)
        inside (fn [layer begin ts] (some (fn [t] (when (and (= layer (:token/layer t)) (< (:token/begin t) begin (:token/end t))) t)) ts))]
    (mapv (fn [{:token/keys [id layer begin] :as z}]
            (let [p (:token/begin (was id))
                  t (inside layer begin kept)
                  w (some-> t :token/id was)
                  m (when-not t (inside layer begin made))]
              (cond
                m (let [{mb :token/begin me :token/end} m
                        x (if (< (- begin mb) (- me begin)) mb me)]
                    (assoc z :token/begin x :token/end x))
                (or (nil? t) (nil? w) (nil? p)) z
                (>= p (:token/end w)) (assoc z :token/begin (:token/end t) :token/end (:token/end t))
                (<= p (:token/begin w)) (assoc z :token/begin (:token/begin t) :token/end (:token/begin t))
                :else z)))
          points)))

(defn follow-sentences
  "`kept` (tokens as a text edit left them) with each follower's
  (`follower?`, a row: a token of a layer that forbids overlap beside the
  words) edges placed by one rule, edge by edge (FX-D-TEXT):
  - An edge on a sentence boundary (a token of a layer in `partitioning`),
    a begin at a sentence's begin or first letter, an end at its end or
    after its last letter, of a row over that whole sentence goes where
    that edge of the sentence goes after the partition's gap-fill (see
    `compensate-partition-layers!`). An edge on whitespace keeps the
    sentence's whitespace there, an edge on a letter is moved off
    whitespace onto the sentence's letters. So text typed where such an
    edge meets the boundary goes with the sentence the partition rule
    chooses, and the row holds it when it is on that sentence's side. Text
    typed in the whitespace between such an edge and the row's letters
    counts as typed at the boundary (FX-E-TEXT, REV4-TEXT-1).
  - Such an edge of a row over part of the sentence takes only the text
    typed right at it (`typed-at`) that the sentence took after the
    gap-fill, where the plain rule left the edge beside that text.
  - Any other edge stays where the plain rule placed it.
  - No edge leaves out what the row holds as its own (`held`, of its old
    extent less that boundary whitespace: its old text left and the text
    typed strictly inside it), so text typed inside a row stays in it and
    no letter a row held leaves it (REV4-TEXT-2).
  - Two rows of a layer that did not overlap do not: where two edges cross,
    they meet at the one that stayed put, else at the one that keeps what
    each row holds, else every row of the layer keeps the plain placement.
  `heads` are the sentences to be made at the start of the text (see
  `apply-plain-gaps`), `nw` the new text's code points, `held` a function
  of an old extent `[b e]` giving the new extent of what it holds, or nil,
  and `typed-at` one of an old position giving the new extent of the text
  inserted there, or nil."
  [^ints o old-tokens kept heads ^ints nw partitioning follower? held typed-at]
  (let [n (alength nw)
        lead (fn [^ints cs b e] (loop [x b] (if (and (< x e) (space? (aget cs x))) (recur (inc x)) x)))
        tail (fn [^ints cs b e] (loop [x e] (if (and (> x b) (space? (aget cs (dec x)))) (recur (dec x)) x)))
        was (into {} (map (juxt :token/id identity)) old-tokens)
        now (into {} (map (juxt :token/id identity)) kept)
        parts (filter #(partitioning (:token/layer %)) old-tokens)
        ;; each surviving partition token's extent after the gap-fill
        filled (into {}
                     (mapcat (fn [[layer ts]]
                               (let [head? (some #(= layer (:token/layer %)) heads)
                                     live (vec (sort-by :token/begin (keep #(now (:token/id %)) ts)))
                                     c (count live)]
                                 (map-indexed (fn [i t]
                                                [(:token/id t)
                                                 [(if (and (zero? i) (not head?)) 0 (:token/begin t))
                                                  (if (= i (dec c)) n (:token/begin (live (inc i))))]])
                                              live))))
                     (group-by :token/layer parts))
        ;; old edge position -> where an edge there goes, from each
        ;; sentence's old edges (with and without its whitespace) to its new
        ;; ones, kept where every partition agrees: `:to`, the sentences'
        ;; text `:over` (its letters, or all of it when it has none) and
        ;; their new extents `:now`
        agreed (fn [pairs]
                 (into {}
                       (keep (fn [[x ys]] (let [ms (map second ys)]
                                            (when (= 1 (count (into #{} (map :to) ms)))
                                              [x {:to (:to (first ms)) :over (map :over ms) :now (map :now ms)}]))))
                       (group-by first pairs)))
        edges (for [{:token/keys [id begin end]} parts
                    :let [[nb ne] (filled id)]
                    :when nb]
                (let [ob (lead o begin end) oe (tail o begin end)
                      lb (lead nw nb ne) le (tail nw nb ne)
                      letters? (< ob oe)
                      new-letters? (< lb le)
                      e (fn [x to] [x {:to to :over (if letters? [ob oe] [begin end])
                                       :now [nb ne]}])]
                  {:begins (cond-> [(e begin (if (or (space? (aget o begin)) (not new-letters?)) nb lb))]
                             (and letters? (not= ob begin)) (conj (e ob (if new-letters? lb nb))))
                   :ends (cond-> [(e end (if (or (space? (aget o (dec end))) (not new-letters?)) ne le))]
                           (and letters? (not= oe end)) (conj (e oe (if new-letters? le ne))))}))
        begin-at (agreed (mapcat :begins edges))
        end-at (agreed (mapcat :ends edges))
        ;; where an edge goes: a row over the whole of the sentence there
        ;; follows the sentence's edge, a row over part of it takes the text
        ;; typed right at its edge that the sentence took, where the plain
        ;; rule left the edge beside it, and nothing else
        whole? (fn [{:keys [over]} begin end] (every? (fn [[x y]] (and (<= begin x) (<= y end))) over))
        place (fn [{:keys [to now] :as at} begin end begin? plain]
                (if (whole? at begin end)
                  to
                  (when-let [[x y] (typed-at (if begin? begin end))]
                    (let [[x y] (reduce (fn [[x y] [nb ne]] [(max x nb) (min y ne)]) [x y] now)
                          [x y] (if begin?
                                  [(if (space? (aget o begin)) x (lead nw x y)) y]
                                  [x (if (space? (aget o (dec end))) y (tail nw x y))])]
                      (when (and (< x y) (<= x plain y))
                        (if begin? (min x plain) (max y plain)))))))
        ;; each follower, where its edges go: `:b` `:e`, what it holds,
        ;; `:hb` `:he`, and whether each edge followed a sentence
        rows (keep (fn [{:token/keys [id] :as t}]
                     (let [{:token/keys [begin end]} (was id)]
                       (when (and begin (< begin end) (follower? t))
                         (let [ba (begin-at begin)
                               ea (end-at end)
                               ;; text typed in the whitespace where a row over
                               ;; whole sentences meets a sentence boundary
                               ;; counts as typed at the boundary, so it goes
                               ;; with the sentence that takes it
                               hb* (if (and ba (whole? ba begin end)) (lead o begin end) begin)
                               he* (if (and ea (whole? ea begin end)) (tail o begin end) end)
                               [hb he] (when (< hb* he*) (held [hb* he*]))
                               ;; every edge keeps what the row holds
                               pb (cond-> (:token/begin t) hb (min hb))
                               pe (cond-> (:token/end t) he (max he))
                               fb (some-> ba (place begin end true pb))
                               fe (some-> ea (place begin end false pe))
                               b (cond-> (or fb pb) hb (min hb))
                               e (cond-> (or fe pe) he (max he))]
                           (if (< b e)
                             {:id id :layer (:token/layer t) :old begin :b b :e e :hb hb :he he
                              :fb (and fb (= b fb)) :fe (and fe (= e fe))}
                             {:id id :layer (:token/layer t) :old begin :b (:token/begin t) :e (:token/end t)
                              :hb hb :he he})))))
                   kept)
        ;; where two rows of a layer now cross, one cut between them
        placed (into {}
                     (mapcat (fn [[_ rs]]
                               (let [rs (vec (sort-by :old rs))
                                     out (reduce
                                          (fn [out r]
                                            (let [p (peek out)]
                                              (if (and p (> (:e p) (:b r)))
                                                (let [lo (or (:he p) (inc (:b p)))
                                                      hi (or (:hb r) (dec (:e r)))
                                                      in? #(<= lo % hi)
                                                      c1 (:e p) c2 (:b r)
                                                      cut (cond (and (in? c2) (not (:fb r))) c2
                                                                (and (in? c1) (not (:fe p))) c1
                                                                (in? c2) c2
                                                                (in? c1) c1
                                                                (<= lo hi) (max lo (min hi c2)))]
                                                  (if cut
                                                    (conj (pop out) (assoc p :e cut) (assoc r :b cut))
                                                    (reduced nil)))
                                                (conj out r))))
                                          [] rs)]
                                 ;; nothing keeps both: the plain placement
                                 (map (juxt :id identity)
                                      (or out (map #(let [t (now (:id %))] (assoc % :b (:token/begin t) :e (:token/end t))) rs)))))
                             (group-by :layer rows)))]
    (mapv (fn [{:token/keys [id] :as t}]
            (if-let [{:keys [b e]} (placed id)]
              (assoc t :token/begin b :token/end e)
              t))
          kept)))

(defn- keep-to-words
  "`placed` (the tokens `apply-plain-gaps` placed, `::gone` marking the
  deleted) with each token under the words (`child?`, a layer in
  `children`) cut to the new extent of every word (a token on a layer in
  `word-layers`) that held it before, so whitespace a word was moved off at
  an edge leaves the tokens under it too, though they began or ended on it
  (REV-FX-R3 S3: a morpheme ` l-` stayed on the space its word `Qǃu l-` was
  moved off when `Qǃu` was deleted). The words and the tokens under them
  take the same letters from every gap, so the cut only ever takes
  whitespace. One whose words all went goes too: its letters were theirs,
  so only whitespace is left of it (REV-BL-AGENT-1). A token no word held
  stays where it is."
  [old-tokens placed children word-layers]
  (let [children (set children)
        word-layers (set word-layers)
        was (into {} (map (juxt :token/id identity)) old-tokens)
        now (into {} (map (juxt :token/id identity)) placed)
        ;; per word layer, its old words by begin (they never overlap)
        words (reduce (fn [m {:token/keys [layer begin] :as t}]
                        (if (word-layers layer) (update m layer (fnil assoc (sorted-map)) begin t) m))
                      {} old-tokens)
        holders (fn [ob oe]
                  (keep (fn [by-begin]
                          (when-let [[_ w] (first (rsubseq by-begin <= ob))]
                            (when (<= oe (:token/end w)) w)))
                        (vals words)))]
    (if (or (empty? children) (empty? words))
      placed
      (mapv (fn [{:token/keys [id layer begin end] :as t}]
              (let [{ob :token/begin oe :token/end} (was id)]
                (if (or (::gone t) (nil? ob) (not (children layer)))
                  t
                  (let [held (holders ob oe)
                        ws (keep #(let [w (now (:token/id %))] (when-not (::gone w) w)) held)
                        b (reduce max begin (map :token/begin ws))
                        e (reduce min end (map :token/end ws))]
                    (cond ;; its word went, so it is left only whitespace
                      (and (seq held) (empty? ws)) (assoc t ::gone true)
                      (and (= b begin) (= e end)) t
                      (< b e) (assoc t :token/begin b :token/end e)
                      :else (assoc t ::gone true))))))
            placed))))

(defn- one-word-fn
  "A function of two words of a layer that follow each other once a save is
  made, `a` and `b` the stored words they are of and `p` and `q` where each
  stands then: whether the save makes the two one (see `join-parted-words`).
  They touch, `o` (the old text) has whitespace between `a` and `b`, neither
  is one `apart?` keeps out, and no layer in `partitioning` (sentences) has
  them in two of its tokens."
  [^ints o old-tokens apart? partitioning]
  (let [parts (filter #(partitioning (:token/layer %)) old-tokens)
        holds? (fn [{:token/keys [begin end]} t] (and (<= begin (:token/begin t)) (< (:token/begin t) end)))]
    (fn [a p b q]
      (and (= (:token/end p) (:token/begin q))
           (some #(space? (aget o %)) (range (:token/end a) (:token/begin b)))
           (not (apart? p)) (not (apart? q))
           (every? #(= (holds? % a) (holds? % b)) parts)))))

(defn- split-spaced-words
  "`{:placed :made}`: `placed` (the tokens `apply-plain-gaps` placed,
  `::gone` marking the deleted) with each word (`word?`) that the edit typed
  whitespace inside split there, and `made`, the new tokens the split
  makes (Luke, 2026-10-02: ud splits a word a space is typed in), each
  cut from a token naming it under `:token/from`, whose
  `preserveOnSplit` keys and precedence the save gives it. A word is
  cut only at the runs of whitespace holding typed whitespace, never at
  spaces it had. It stays on the part holding the most of its old letters
  (the first on a tie), with what hangs off it, and each other part holding
  one of its old letters is a new token of its layer (a part of typed text
  alone is text typed apart from the word, in no word).

  A part the save makes one word with a neighbour (`one-word?`, see
  `join-parted-words`) is letters given to that neighbour, so a space moved
  within the text (`itr aem` typed as `i traem`) moves letters from one word
  to the other and both keep what hangs off them. The word stays on such a
  part only when it has no other that can be a word (`apart?`), and nothing
  under the word is made or dealt for it.

  The tokens under the word (`child?`) are placed by where they stand
  (2026-10-06). One as long as the word stays with it, and each new part
  gets one new token of that layer as long as it, which is cut from no
  token and so names none under `:token/from`: it takes no metadata
  (HUNT-igt R4: a morpheme nobody proposed read as machine work) and,
  under `:token/precedence`, the precedence of the first of them, nulls
  last, else 1 where none stores one. Only on a layer that
  deals its tokens out (`dealt?`, the words of a multi-word token) do those
  as long as the word go one to each part, in order of precedence, when
  there are as many of them as parts (`can't`, `ca` + `n't`, typed as
  `ca n't`, leaves each word on its own part). One shorter than the word
  goes with the part it lies in, cut to it. One reaching over a cut stays
  on the part the word stays on (else the first it reaches), cut to it,
  and each other part it reaches gets a new token of its layer over its
  letters there. One holding no letter of any part is deleted.

  Any other token that stood strictly inside the word goes to the part
  holding most of its kept letters, cut to it, and is deleted when it holds
  nothing of any. Another token as long as the word stays with it, and one
  over several words that began or ended with it begins or ends where it
  does now. A row (`row?`) stays where the plain rule placed it, so a
  split moves no row. `typed?` says whether a new-body position holds typed
  text."
  [^ints nw old-tokens placed {:keys [word? joinable? one-word? apart? part? typed? child? dealt? row?]}]
  (let [was (into {} (map (juxt :token/id identity)) old-tokens)
        letter-at? (fn [i] (and (not (typed? i)) (not (space? (aget nw i)))))
        ;; the old letters kept, by new position
        kept (fn [x y] (count (filter letter-at? (range x y))))
        ;; the parts of each word whitespace is typed in: id -> [[x y] ...]
        cut-up (into {}
                     (keep (fn [{:token/keys [id begin end] :as t}]
                             (when (and (word? t) (not (::gone t)) (was id))
                               ;; the whitespace runs holding typed whitespace
                               (let [cuts (loop [i begin out [] run nil]
                                            (if (< i end)
                                              (if (space? (aget nw i))
                                                (recur (inc i) out (let [[x t?] (or run [i false])] [x (or t? (typed? i))]))
                                                (recur (inc i) (if (and run (second run)) (conj out [(first run) i]) out) nil))
                                              out))]
                                 (when (seq cuts)
                                   (let [pieces (mapv vector (cons begin (map second cuts)) (concat (map first cuts) [end]))]
                                     ;; a part with none of its old letters is
                                     ;; text typed apart from it, in no word
                                     [id (or (not-empty (filterv #(pos? (apply kept %)) pieces)) [(first pieces)])]))))))
                     placed)
        piece-of (fn [t [x y]] (assoc t :token/begin x :token/end y))
        ;; the parts that are one word with a neighbour's: #{[id [x y]]}
        given (into #{}
                    (mapcat (fn [[_ ts]]
                              (->> ts
                                   (sort-by :token/begin)
                                   (mapcat (fn [t] (if-let [ps (cut-up (:token/id t))] (map #(piece-of t %) ps) [t])))
                                   (partition 2 1)
                                   (mapcat (fn [[p q]]
                                             (when (one-word? (was (:token/id p)) p (was (:token/id q)) q) [p q])))
                                   (map (juxt :token/id (juxt :token/begin :token/end))))))
                    (when (seq cut-up)
                      (group-by :token/layer (filter #(and (joinable? %) (not (::gone %)) (was (:token/id %))) placed))))
        ;; old extent -> {:keep [x y] :pieces [[x y] ...] :given #{[x y]} :layer},
        ;; `:given` the parts beside the one it stays on that are a neighbour's
        splits (into {}
                     (keep (fn [{:token/keys [id layer] :as t}]
                             (when-let [pieces (cut-up id)]
                               (let [given? #(contains? given [id %])
                                     most (fn [ps] (when (seq ps)
                                                     (let [best (reduce max (map #(apply kept %) ps))]
                                                       (first (filter #(= best (apply kept %)) ps)))))
                                     kp (most pieces)
                                     kp (or (when (given? kp)
                                              (most (remove #(or (given? %) (apart? (piece-of t %))) pieces)))
                                            kp)]
                                 [((juxt :token/begin :token/end) (was id))
                                  {:keep kp :pieces pieces :layer layer :id id
                                   :given (into #{} (filter #(and (not= kp %) (given? %))) pieces)}]))))
                     placed)
        live? (fn [t] (and (not (::gone t)) (was (:token/id t)) (not (part? t)) (not (word? t))))
        ;; by stored precedence, nulls last, then id, as the split route
        ;; orders them (`plaid.sql.token/split-straddlers!`)
        prec #(:token/precedence (was (:token/id %)))
        by-precedence #(sort-by (juxt (comp nil? prec) (fn [t] (or (prec t) 0)) (comp str :token/id)) %)
        ;; the tokens under a split word as long as it, by word and layer
        under (group-by (fn [t] (let [{ob :token/begin oe :token/end} (was (:token/id t))]
                                  [[ob oe] (:token/layer t)]))
                        (filter #(and (live? %) (child? %)
                                      (let [{ob :token/begin oe :token/end} (was (:token/id %))]
                                        (splits [ob oe])))
                                placed))
        ;; those that go one to each part: id -> part
        shared (into {}
                     (mapcat (fn [[[w l] ts]]
                               (let [{:keys [pieces given]} (splits w)
                                     pieces (remove given pieces)]
                                 (when (and (dealt? l) (= (count ts) (count pieces)))
                                   (map vector
                                        (map :token/id (by-precedence ts))
                                        pieces)))))
                     under)
        ;; the split word a token stood strictly inside, by its old extent
        inside-of (fn [ob oe]
                    (when ob
                      (some (fn [[[wb we] :as e]] (when (and (<= wb ob) (<= oe we) (not (and (= wb ob) (= oe we)))) e))
                            splits)))
        ;; a token under a split word, shorter than it: id -> {:home [x y]
        ;; :others [[x y] ...]}, the part it stays on and the others it
        ;; reaches, each cut to it (nil home: it reaches none)
        placed-under (into {}
                           (keep (fn [{:token/keys [id begin end] :as t}]
                                   (let [{ob :token/begin oe :token/end} (was id)]
                                     (when (and (live? t) (child? t))
                                       (when-let [[w {kp :keep :keys [pieces]}] (inside-of ob oe)]
                                         (let [reach (filterv (fn [[x y]] (pos? (kept x y)))
                                                              (map (fn [[x y]] [(max begin x) (min end y)]) pieces))
                                               home (or (first (filter (fn [[x y]] (and (<= (first kp) x) (<= y (second kp)))) reach))
                                                        (first reach))]
                                           [id {:word w :home home :others (filterv #(not= % home) reach)}]))))))
                           placed)
        made (into []
                   (mapcat (fn [[w {kp :keep :keys [pieces given layer id]}]]
                             ;; one new token per token reaching over a cut,
                             ;; even where two reach the same letters, each
                             ;; naming under `:token/from` the token it was
                             ;; cut from (for `preserveOnSplit`)
                             (for [p pieces
                                   t (concat
                                      (when (not= p kp)
                                        (cons {:token/layer layer :token/begin (first p) :token/end (second p)
                                               :token/from id}
                                              (keep (fn [[[w2 l] ts]]
                                                      (when (and (= w2 w) (not (given p)) (not (shared (:token/id (first ts)))))
                                                        ;; cut from nothing, so bare (HUNT-igt R4),
                                                        ;; first among the tokens it stands for,
                                                        ;; else 1 where none stores one
                                                        {:token/layer l :token/begin (first p) :token/end (second p)
                                                         :token/precedence (or (prec (first (by-precedence ts))) 1)}))
                                                    under)))
                                       ;; the pieces of the tokens under it
                                       ;; reaching over a cut, on this part
                                      (for [c placed
                                            :let [pu (placed-under (:token/id c))]
                                            :when (= w (:word pu))
                                            [x y] (:others pu)
                                            :when (and (<= (first p) x) (<= y (second p)))]
                                        {:token/layer (:token/layer c) :token/begin x :token/end y
                                         :token/from (:token/id c)}))]
                               t)))
                   splits)
        edge-moves (into {} (map (fn [[[ob _] {[x y] :keep}]] [ob [x y]])) splits)
        end-moves (into {} (map (fn [[[_ oe] {[x y] :keep}]] [oe [x y]])) splits)]
    (if (empty? splits)
      {:placed placed :made []}
      {:placed
       (mapv (fn [{:token/keys [id begin end] :as t}]
               (let [{ob :token/begin oe :token/end} (was id)
                     inside (second (inside-of ob oe))]
                 (cond
                   (or (::gone t) (nil? ob) (part? t) (row? t)) t
                   (shared id) (let [[x y] (shared id)] (assoc t :token/begin x :token/end y))
                   (splits [ob oe]) (let [[x y] (:keep (splits [ob oe]))] (assoc t :token/begin x :token/end y))
                   ;; under a split word, shorter than it: where it stands
                   (contains? placed-under id)
                   (if-let [[x y] (:home (placed-under id))]
                     (assoc t :token/begin x :token/end y)
                     (assoc t ::gone true))
                   ;; inside a split word: to the part holding most of it
                   inside
                   (let [in (fn [[x y]] [(max begin x) (min end y)])
                         score (fn [p] (let [[b e] (in p)] [(kept b e) (- e b)]))
                         best (reduce (fn [a p] (if (pos? (compare (score p) (score a))) p a)) (:pieces inside))
                         [b e] (in best)]
                     (if (< b e) (assoc t :token/begin b :token/end e) (assoc t ::gone true)))
                   ;; over several words: an edge at a split word's edge follows it
                   :else (let [b (if-let [[x _] (edge-moves ob)] x begin)
                               e (if-let [[_ y] (end-moves oe)] y end)]
                           (if (< b e) (assoc t :token/begin b :token/end e) t)))))
             placed)
       :made made})))

(defn- join-parted-words
  "`{:kept :made :joins}`: `kept` and `made` (the tokens a save leaves and the
  new ones it makes, as `apply-plain-gaps` has them) with the words the save
  made touch joined (Luke, 2026-12-29), the mirror of `split-spaced-words`.
  Two words of a layer (`word?`) that follow each other once the save is made,
  with whitespace somewhere between them before it, are one word when they
  touch after it, whatever else the save deleted or typed between them. So any
  number of words that come to touch are one, and words that touched before
  (a script without spaces, `ca` + `n't`) never join.

  These stay apart though they touch (`one-word?`, see `one-word-fn`):
  - a word that is only punctuation as the save leaves it, or one the
    layer's ignored-tokens rule ignores
  - words that were in two sentences, since a word lies in one sentence and
    the save joins none.

  The joined word is the first of its words that is stored, else the first
  the save makes, over the extent of them all. Of the stored words of a run,
  `:joins` says what the save has to merge: `{:into :gone}`, the id of the
  one that stays and those of the others, in order, which are in no other
  list. What lies under them stays as it is, as after a merge of the tokens,
  and the layer rules settle it.

  A run with one stored word is that word taking the letters a split gave it
  (see `split-spaced-words`), as if they were typed against it: the tokens
  that began or ended with it (`grows?`, no sentence and no row) take them
  too, but on a layer with a token on those letters."
  [old-tokens kept made {:keys [word? one-word? grows?]}]
  (let [was (into {} (map (juxt :token/id identity)) old-tokens)
        source (fn [t] (was (or (:token/id t) (:token/from t))))
        runs (into []
                   (comp (mapcat (fn [[_ ts]]
                                   (reduce (fn [rs t]
                                             (let [p (peek (peek rs))]
                                               (if (and p (one-word? (source p) p (source t) t))
                                                 (conj (pop rs) (conj (peek rs) t))
                                                 (conj rs [t]))))
                                           [] (sort-by :token/begin ts))))
                         (filter next))
                   (group-by :token/layer (filter #(and (word? %) (source %)
                                                        (< (:token/begin %) (:token/end %)))
                                                  (concat kept made))))]
    (if (empty? runs)
      {:kept kept :made made :joins []}
      (let [plans (mapv (fn [ts]
                          (let [stay (or (first (filter :token/id ts)) (first ts))]
                            {:stay stay
                             :wide (assoc stay :token/begin (:token/begin (first ts)) :token/end (:token/end (peek ts)))
                             :rest (remove #(identical? stay %) ts)}))
                        runs)
            widened (into {} (map (juxt :stay :wide)) plans)
            gone (into #{} (mapcat :rest) plans)
            settle (fn [ts] (into [] (comp (remove gone) (map #(widened % %))) ts))
            given (filter (fn [{:keys [stay] rs :rest}] (and (:token/id stay) (not-any? :token/id rs))) plans)
            ;; where such a word began, or ended, by where it does now
            edges (fn [k] (into {} (keep (fn [{:keys [stay wide]}] (when (not= (k stay) (k wide)) [(k stay) (k wide)]))) given))
            begins (edges :token/begin)
            ends (edges :token/end)
            free? (fn [layer x y] (not-any? #(and (= layer (:token/layer %)) (< (:token/begin %) y) (< x (:token/end %))) kept))
            grow (fn [{:token/keys [layer begin end] :as t}]
                   (let [b (begins begin) e (ends end)]
                     (cond-> t
                       (and b (free? layer b begin)) (assoc :token/begin b)
                       (and e (free? layer end e)) (assoc :token/end e))))]
        {:kept (cond->> (settle kept)
                 (seq given) (mapv #(if (grows? %) (grow %) %)))
         :made (settle made)
         :joins (into []
                      (keep (fn [{:keys [stay] rs :rest}]
                              (when-let [ids (seq (keep :token/id rs))]
                                {:into (:token/id stay) :gone (vec ids)})))
                      plans)}))))

(defn- word-token?
  "Whether a token of `tokens` is a word, the one answer every path reads:
  a token on a layer in `word-layers`, or, when no token of `tokens` is on
  one (no word layer, or one that holds no token yet), any token on no
  layer in `partitioning`."
  [tokens partitioning word-layers]
  (let [ws (set word-layers)
        ps (set partitioning)]
    (if (some #(ws (:token/layer %)) tokens)
      #(contains? ws (:token/layer %))
      #(not (contains? ps (:token/layer %))))))

(defn save-roles
  "What each layer and token of `tokens` is to a save under `roles` (see
  `layer-roles`), worked out once: `roles` with `:partitioning`,
  `:deciders`, `:children`, `:dealt` and `:exclusive` as sets, and
  - `:decides?`: whether a token is a word, which decides where typed text
    goes (see `word-token?`, so every token on no partition when no token
    of `tokens` is on a deciding layer).
  - `:decider-layers`: the layers of the tokens of `tokens` that decide.
  - `:word?`: whether a token is a word to a split: one on a deciding
    layer, or one that decides when the text has no deciding layer. In a text whose word layer holds no token
    yet the rows decide in the words' place, but they are no words here
    (REV6-TEXT-1, REV7-TEXT-4).
  - `:row?`: whether a layer is a row, which forbids overlap and is no
    partition, no child, and no layer of a token that decides.
  - `:follower?`: whether a token follows the sentences (see
    `follow-sentences`): a row's, or, where the text has a deciding layer,
    one of any other layer that forbids overlap and is no partition, no
    child and not that layer, so the rows follow the sentences also where
    the word layer holds no token yet and the rows decide in its place.
  - `:child?`, `:dealt?`: whether a layer is nested under the words, and
    whether its tokens are dealt (see `layer-roles`)."
  [{:keys [partitioning deciders children dealt exclusive] :as roles} tokens]
  (let [partitioning (set partitioning)
        word-layers (set deciders)
        children (set children)
        dealt (set dealt)
        exclusive (set exclusive)
        decides? (word-token? tokens partitioning word-layers)
        decider-layers (into #{} (comp (filter decides?) (map :token/layer)) tokens)
        row? (fn [l] (and (contains? exclusive l) (not (partitioning l))
                          (not (decider-layers l)) (not (contains? children l))))]
    (assoc roles
           :partitioning partitioning
           :deciders word-layers
           :children children
           :dealt dealt
           :exclusive exclusive
           :decides? decides?
           :decider-layers decider-layers
           :word? (if (seq word-layers) #(contains? word-layers (:token/layer %)) decides?)
           :row? row?
           :follower? #(let [l (:token/layer %)]
                         (or (row? l)
                             (and (seq word-layers) (contains? exclusive l) (not (partitioning l))
                                  (not (contains? children l)) (not (contains? word-layers l)))))
           :child? #(contains? children %)
           :dealt? #(contains? dealt %))))

(defn apply-plain-gaps
  "What `gaps` (old-body code points, in order, never touching, each
  `{:start a :end b :value v}`, see `compose-edits`) do to `old` and to
  `tokens` taken the plain way, the layers as `roles` has them (see
  `layer-roles`, and `save-roles` for what is made of them). Returns
  `{:text :tokens :deleted}` as `apply-text-edits` does, with `:heads`, the
  sentences made over a line typed before the first one, and with
  `:split-on-space`, `:made`, the new tokens of the words a typed space
  split (see `split-spaced-words`: only tokens on a deciding layer when the
  text names one, so a text whose word layer holds no token has nothing
  split), each `{:token/layer :token/begin :token/end}`, a word before the
  tokens under it. `:dealt` names the layers under the words whose tokens
  as long as a split word are dealt one to each part (see
  `split-spaced-words`). It also gives `:joins`, the words the save made
  touch, which are one word (see `join-parted-words`): `:tokens` holds the
  word that stays over the extent of them all, and neither `:tokens` nor
  `:deleted` the words merged into it. `:letter-like` names the code points
  that are letters to the punctuation rule below (see `punct?`), and
  `:kept-out?` the code points the word layer's ignored-tokens rule leaves
  out of a word (see `ignored-rule`), or is nil when it leaves none out.
  `:ignored-word?` answers whether a layer's rule ignores a word spelled
  with the given code points.

  A gap that both deletes and types is a delete and an insert at the same
  place (R42). For a token with text, [B, E):
  - A gap strictly inside it grows or shrinks it (a space typed inside is
    inside it), and so does a gap that only deletes reaching one of its
    ends from inside.
  - A gap that takes its last letters, or stands right after it, gives it
    the letters the new text starts with, up to the first whitespace, when
    its last letter kept is not whitespace. Likewise a gap that takes its
    first letters or stands right before it gives it the letters the new
    text ends with, after the last whitespace, when its first letter kept is
    not whitespace. New text with no whitespace between two such tokens
    goes to the word the gap cuts at that end, when it can take it, else
    the first.
  - For a word, a token under it and a token beside it on a layer that
    allows overlap, a code point `:kept-out?` holds counts as whitespace
    does in the point above, except that it parts nothing: it is in no
    word when typed at a word's edge, so `, sipa` typed after `ama` leaves
    the word `ama`, and `s,` leaves `amas`, while one typed strictly inside
    a word is the word's (Luke, 2026-11-11). Where two words meet with no
    whitespace, the letters before the first such code point go to the
    word before and those after the last to the word after, whatever
    `side` says. A sentence and a row take the text as they did.
  - A word, a token under it or a token beside it on a layer that allows
    overlap (a node) goes when none of its letters is left, whatever is
    typed in their place: a word typed over whole goes, and so do the
    words of a paste that covers them, the same words typed again or not.
  - A sentence, or a token of a layer that forbids overlap and is no word
    layer and none under one (a row, a time-alignment segment), holds the
    text a gap types reaching one of its ends from inside, and a gap that
    is exactly its text (a sentence with its separator) goes to it alone,
    which keeps its place on it.
  - Where new text goes is decided by the words, the tokens on a layer in
    `:deciders` (else every token on no layer in `:partitioning`), and the
    other tokens follow them, so a sentence or a time-alignment segment
    keeps to the words' edges and no two tokens of a layer overlap.
  - Text a gap only types between two tokens of a partition (sentences)
    goes to the one after when typed after whitespace with no line break
    between it and that token's first letter, or right after punctuation
    the one before ends on with no whitespace, and else to the one before
    (Luke, 2026-10-15), and so does the text of every other gap that only
    types in the same whitespace before it. Each such text goes to the
    first token of the partition beginning at or after it, so a token
    holding only whitespace there takes it and none is left empty, alone
    or with the others. A gap in that whitespace that deletes ends the
    run: text typed before it goes to the one before. Text holding a line
    break goes to the one before.
  - A gap that takes all of it, and more, deletes it, and so does one that
    deletes exactly its text.
  - The new text between the letters given to the tokens either side
    belongs to neither.
  - A token left beginning or ending on whitespace it did not begin or end
    on is moved off it onto its letters (`ki` deleted from `thung ki` leaves
    the word on `thung`), and one left with only whitespace is deleted.
  - A token under a word is then cut to that word (see `keep-to-words`),
    so whitespace the word was moved off leaves it too.

  A zero-width token is moved as `apply-text-edits` moves it."
  ([^String old tokens gaps {:keys [split-on-space head-layers letter-like kept-out? ignored-word?] :as roles}]
   (let [^ints o (.toArray (.codePoints old))
         len (alength o)
         gaps (vec gaps)
         k (count gaps)
         info (mapv (fn [{:keys [start end value]}]
                      (let [^ints v (.toArray (.codePoints ^String value))
                            n (alength v)
                            run (fn [stop? idx] (loop [i 0] (if (and (< i n) (not (stop? (aget v (int (idx i)))))) (recur (inc i)) i)))
                            ;; the new text's ends a token takes: a sentence's
                            ;; or a row's up to the first whitespace (`:held`),
                            ;; a word's also up to the first code point its
                            ;; layer leaves out (`:word`)
                            sides (fn [stop?]
                                    (let [lead (run stop? identity)
                                          trail (run stop? #(- n 1 %))]
                                      {:lead lead :trail trail
                                       :word? (and (= lead n) (not-any? stop? v))
                                       :before-ok (and (pos? lead) (pos? start) (not (space? (aget o (dec start)))))
                                       :after-ok (and (pos? trail) (< end len) (not (space? (aget o end))))}))
                            held (sides space?)]
                        {:a start :b end :n n :v v :delta (- n (- end start))
                         :held held
                         :word (if kept-out? (sides #(or (space? %) (kept-out? %))) held)}))
                    gaps)
         new-body (gaps-body old gaps)
         ^ints nw (.toArray (.codePoints ^String new-body))
        ;; shift[i]: what the gaps before gap i add to a position
         shift (long-array (inc k))
         _ (dotimes [i k] (aset shift (inc i) (+ (aget shift i) (long (:delta (info i))))))
         starts (long-array (map :start gaps))
        ;; the last gap starting at or before x, or -1
         at-or-before (fn [x] (dec (upper-bound starts x)))
         wide (filterv #(< (:token/begin %) (:token/end %)) tokens)

         zero (filterv #(= (:token/begin %) (:token/end %)) tokens)
        ;; The tokens that decide where new text goes: the words, those on a
        ;; deciding layer, else every token on no partition. The others
        ;; (sentences, time-alignment segments) follow them.
         {:keys [partitioning decides? decider-layers row?] word-layers :deciders :as save}
         (save-roles roles wide)
         punct-word? (fn [t] (and (contains? word-layers (:token/layer t)) (punct-only? o letter-like t)))
        ;; A sentence or a row holds the text typed over it, its whole text
        ;; too: a token of a partition, or of a layer that forbids overlap and
        ;; is no word layer and none under one (a transcript row, a
        ;; segment), by the layers' shape alone. Every other token (a word,
        ;; what lies under it, a node beside it) goes when none of its old
        ;; letters is left, whatever is typed in their place (R42).
         holds-typed? (fn [{:token/keys [layer]}]
                        (or (contains? partitioning layer)
                            (and (contains? (:exclusive save) layer) (not (contains? word-layers layer))
                                 (not ((:child? save) layer)))))
         ;; whether a token that is no sentence or row loses every old letter
         ;; it had (whitespace aside) to the gaps that delete
         doomed? (fn [{:token/keys [begin end] :as t}]
                   (and (not (holds-typed? t))
                        (let [g (at-or-before (dec end))]
                          ;; some gap that deletes reaches into it
                          (and (>= g 0)
                               (some (fn [h] (let [{:keys [a b]} (info h)] (and (< a b) (< a end) (< begin b))))
                                     (take-while #(and (>= % 0) (< begin (:b (info %)))) (iterate dec g)))
                               (some #(not (space? (aget o %))) (range begin end))
                               (loop [x begin]
                                 (if (< x end)
                                   (let [h (at-or-before x)
                                         {:keys [a b]} (when (>= h 0) (info h))]
                                     (cond
                                       (and a (< a b) (<= a x) (< x b)) (recur b)
                                       (space? (aget o x)) (recur (inc x))
                                       :else false))
                                   true))))))
         doomed (into #{} (comp (filter doomed?) (map :token/id)) wide)
         deciders (filterv #(and (decides? %) (not (doomed (:token/id %)))) wide)
        ;; What the words have at each gap: one
        ;; ending at its start or inside it, one beginning inside it or at its
        ;; end, one holding it at its end or at its start (the gap reaches
        ;; that end of the token from inside), one it is exactly.
         flags (let [f (object-array k)
                     mark! (fn [g x] (aset f g (conj (or (aget f g) #{}) x)))]
                 (doseq [{:token/keys [begin end] :as t} deciders
                         ;; a word made only of punctuation (ud's `(`,
                         ;; `.`) takes no text from a gap outside it: a
                         ;; letter typed against it stays apart, as where
                         ;; the punctuation has no token (REV7-IGT-1). A
                         ;; character the layer's rule calls letter-like is
                         ;; a letter here.
                         :let [punct-word? (punct-word? t)]]
                   (let [g (at-or-before end)]
                     (when (>= g 0)
                       (let [{:keys [a b]} (info g)]
                         (if (< a b)
                           (cond
                             (and (< begin a) (<= a end) (< end b)) (when-not punct-word? (mark! g :before))
                             (and (<= begin a) (= end b)) (mark! g :holds-end))
                           (when (and (= end a) (< begin a) (not punct-word?)) (mark! g :before))))))
                   (let [g (at-or-before begin)]
                     (when (>= g 0)
                       (let [{:keys [a b]} (info g)]
                         (if (< a b)
                           (cond
                             (and (< a begin) (<= begin b) (< b end)) (when-not punct-word? (mark! g :after))
                             (and (= begin a) (<= b end)) (mark! g :holds-start))
                           (when (and (= begin a) (< a end) (not punct-word?)) (mark! g :after)))))))
                ;; A gap that is exactly the text of a sentence (with its
                ;; separator) or of a row is that token typed over, which
                ;; keeps it.
                 (doseq [{:token/keys [begin end] :as t} wide
                         :when (holds-typed? t)]
                   (let [g (at-or-before begin)]
                     (when (>= g 0)
                       (let [{:keys [a b]} (info g)]
                         (when (and (< a b) (= begin a) (= end b)) (mark! g :exact))))))
                 f)
         flag? (fn [g x] (contains? (aget ^objects flags g) x))
        ;; an insert's `side`, where two words, two sentences or two rows
        ;; (tokens of a layer that forbids overlap beside the words, the words
        ;; leaving out punctuation) meet at it with no whitespace between,
        ;; else none
         row-ends (into #{} (comp (filter #(row? (:token/layer %))) (map (juxt :token/layer :token/end))) wide)
         sentence-starts (into #{} (comp (filter #(or (partitioning (:token/layer %))
                                                      (row-ends [(:token/layer %) (:token/begin %)])))
                                         (map :token/begin))
                               wide)
         part-starts (into #{} (comp (filter #(partitioning (:token/layer %))) (map :token/begin)) wide)
         ;; whether gap `g`, one that only types, goes to the sentence after
         ;; it (see `typed-to-next?`: text holding a line break is a line
         ;; typed, which goes to the sentence before, to be split off there)
         to-next-sentence? (fn [g] (let [{:keys [a b v]} (info g)] (and (= a b) (typed-to-next? o a v letter-like))))
         ;; where no whitespace stands between two sentences and the first
         ;; ends on punctuation, text typed where they meet with no side
         ;; said goes to the one after
         side-of (fn [g]
                   (let [{:keys [a b]} (info g)]
                     (when (and (= a b) (pos? a) (< a len)
                                (not (space? (aget o (dec a)))) (not (space? (aget o a)))
                                (or (and (flag? g :before) (flag? g :after))
                                    (sentence-starts a)))
                       (or (:side (gaps g))
                           (when (and (part-starts a) (to-next-sentence? g)) :after)))))
         new-at (fn [g] (+ (long (:a (info g))) (aget shift g)))
        ;; [the letters the tokens ending at the gap take, the letters those
        ;; beginning after it take], by the words' edges for every layer, so
        ;; that a partition keeps to them, the sentences and rows reading
        ;; the new text's ends at whitespace (`:held`) and the other tokens
        ;; also at what the words' rule leaves out (`:word`). New text with
        ;; no such code point goes to one side: the word holding the gap at
        ;; that end, else the word before it, else the one after. A gap a
        ;; token is exactly goes to that token alone.
         given-of (fn [kind g]
                    (let [{:keys [n] :as i} (info g)
                          {:keys [lead trail word? before-ok after-ok]} (kind i)
                          before? (and before-ok (or (flag? g :before) (flag? g :holds-end)))
                          after? (and after-ok (or (flag? g :after) (flag? g :holds-start)))]
                      (cond
                        (flag? g :exact) [0 0]
                           ;; the caret said which side it typed on, where
                           ;; two words meet with no whitespace
                        (= :after (side-of g)) [0 (if word? n trail)]
                        (= :before (side-of g)) [(if word? n lead) 0]
                        (not word?) [(if before? lead 0) (if after? trail 0)]
                           ;; a word the gap cuts takes what is typed
                           ;; against what is left of it, before a word
                           ;; it only touches
                        (and (flag? g :holds-end) before-ok) [n 0]
                        (and (flag? g :holds-start) after-ok) [0 n]
                        before? [n 0]
                        after? [0 n]
                        :else [0 0])))
         ;; what a sentence or a row takes, which holds the text typed at
         ;; its edge, and what every other token takes (see `holds-typed?`)
         given-word (mapv #(given-of (if kept-out? :word :held) %) (range k))
         ;; Where the words share the text out and whitespace alone would
         ;; not, the sentences and rows part where the words do, so no word
         ;; reaches into another sentence or row (`x,y` typed where two
         ;; sentences meet: `x,` and `y`).
         given-held (if kept-out?
                      (mapv (fn [g]
                              (let [[hl ht :as held] (given-of :held g)
                                    [wl wt] (given-word g)
                                    n (:n (info g))]
                                (cond
                                  (and (pos? wt) (zero? ht) (pos? hl)) [(- n wt) wt]
                                  (and (pos? wl) (zero? hl) (pos? ht)) [wl (- n wl)]
                                  :else held)))
                            (range k))
                      given-word)
         ;; a word made only of punctuation, a token under it or a node
         ;; beside it takes no text typed where two sentences or rows meet,
         ;; as it takes none where no sentence does (see `punct-word?`)
         given (fn [g t]
                 (cond
                   (holds-typed? t) (given-held g)
                   (and (seq word-layers) (side-of g) (punct-only? o letter-like t)) [0 0]
                   :else (given-word g)))
         given-before (fn [g t] (first (given g t)))
         given-after (fn [g t] (second (given g t)))
        ;; Text typed after whitespace, on the line of the next letter, goes
        ;; to the sentence that letter begins (Luke, 2026-10-15): the
        ;; position of that letter, `q`, for a gap that only types after
        ;; whitespace and goes to the next sentence (`typed-to-next?`), else
        ;; nil. A boundary of a partition at or after the gap, up to `q`,
        ;; moves to the gap's new text.
         next-letter (mapv (fn [g]
                             (let [{:keys [a]} (info g)]
                               (when (and (to-next-sentence? g) (space? (aget o (dec a))))
                                 (loop [x a] (if (space? (aget o x)) (recur (inc x)) x)))))
                           (range k))
        ;; the first gap of the run of such gaps that `g` ends, every one
        ;; of them typing before the same letter: their text goes to the
        ;; sentences beginning at or after each, up to that letter's
         run-start (let [r (long-array k)]
                     (dotimes [g k]
                       (aset r g (if (and (pos? g) (next-letter g) (= (next-letter (dec g)) (next-letter g)))
                                   (aget r (dec g))
                                   g)))
                     r)
        ;; the begins of each partition's tokens, to find a sentence of only
        ;; whitespace between the typed text and the next letter
         part-begins (reduce (fn [m {:token/keys [layer begin]}]
                               (if (partitioning layer) (update m layer (fnil conj (sorted-set)) begin) m))
                             {} wide)
        ;; whether a token of partition `layer` beginning (or ending) at
        ;; `x` begins (or ends) at the text typed in gap `g`, the last gap
        ;; at or before `x`: `x` is no later than the next letter, and no
        ;; other token of the layer begins between the gap and `x`. A
        ;; sentence of only whitespace there takes the text, so none is left
        ;; empty and the sentences keep their order.
         no-begin? (fn [layer a x] (empty? (subseq (get part-begins layer (sorted-set)) >= a < x)))
         to-next? (fn [g layer x]
                    (when (>= g 0)
                      (let [q (next-letter g)]
                        (and q (<= (:a (info g)) x q) (no-begin? layer (:a (info g)) x)))))
        ;; where that token begins (or ends): at the first gap of the run
        ;; with no other token of the layer beginning between it and `x`, so
        ;; each gap's text goes to the first sentence beginning at or after
        ;; it, alone or with the others
         run-at (fn [g layer x]
                  (let [s (aget run-start g)]
                    (loop [h g]
                      (if (and (> h s) (no-begin? layer (:a (info (dec h))) x))
                        (recur (dec h))
                        (new-at h)))))
         placed (mapv (fn [{:token/keys [id begin end layer] :as t}]
                        (if (doomed id)
                          (assoc t ::gone true)
                          (let [gb (at-or-before begin)
                                {:keys [a b n]} (when (>= gb 0) (info gb))
                                nb (cond
                                     (neg? gb) begin
                                     ;; a sentence beginning in the whitespace
                                     ;; after text typed there begins at it
                                     (and (partitioning layer) (to-next? gb layer begin)) (run-at gb layer begin)
                                  ;; a gap took its first letters, or stands
                                  ;; right before it
                                     (and (< a begin) (<= begin b))
                                     (if (<= end b) nil (- (+ (new-at gb) n) (given-after gb t)))
                                     (= a begin)
                                     (cond
                                     ;; the text typed where two words meet
                                     ;; goes whole to the side the caret said
                                       (and (= a b) (or (partitioning layer) (row? layer)) (= :after (side-of gb))) (new-at gb)
                                       (and (= a b) (or (partitioning layer) (row? layer)) (= :before (side-of gb))) (+ (new-at gb) n)
                                       (= a b) (- (+ (new-at gb) n) (given-after gb t))
                                       ;; a gap that deletes its first letters
                                       ;; and types is a delete, then an insert
                                       ;; at its new start, which takes the
                                       ;; letters typed against it (R42). A
                                       ;; sentence or a row holds all of it.
                                       (and (> end b) (not (holds-typed? t))) (- (+ (new-at gb) n) (given-after gb t))
                                       (>= end b) (+ (new-at gb) (given-before gb t))
                                       :else nil)
                                     :else (+ begin (aget shift (inc gb))))
                                ge (at-or-before end)
                                {a2 :a b2 :b n2 :n} (when (>= ge 0) (info ge))
                                ne (cond
                                     (neg? ge) end
                                     ;; and the one before it ends there
                                     (and (partitioning layer) (< begin a2) (to-next? ge layer end)) (run-at ge layer end)
                                   ;; and a row ending there takes it whole
                                     (and (= a2 b2 end) (row? layer) (= :before (side-of ge))) (+ (new-at ge) n2)
                                     (or (= a2 end) (and (< a2 end) (< end b2)))
                                     (if (< begin a2) (+ (new-at ge) (given-before ge t)) nil)
                                     (and (< a2 end) (= end b2))
                                     (cond
                                       ;; and its last letters, at its new end
                                       (and (< begin a2) (not (holds-typed? t))) (+ (new-at ge) (given-before ge t))
                                       (<= begin a2) (- (+ (new-at ge) n2) (given-after ge t))
                                       :else nil)
                                     :else (+ end (aget shift (inc ge))))]
                            (if (and nb ne (< nb ne))
                           ;; off whitespace it did not have at that edge
                              (let [nb (if (space? (aget o begin))
                                         nb
                                         (loop [x nb] (if (and (< x ne) (space? (aget nw x))) (recur (inc x)) x)))
                                    ne (if (space? (aget o (dec end)))
                                         ne
                                         (loop [x ne] (if (and (> x nb) (space? (aget nw (dec x)))) (recur (dec x)) x)))]
                                ;; one left with only whitespace, that had
                                ;; letters, is gone
                                (if (and (< nb ne)
                                         (not (and (every? #(space? (aget nw %)) (range nb ne))
                                                   (some #(not (space? (aget o %))) (range begin end)))))
                                  (assoc t :token/begin nb :token/end ne)
                                  (assoc t ::gone true)))
                              (assoc t ::gone true)))))
                      wide)
         placed (keep-to-words wide placed (:children save) word-layers)
         joinable? (fn [t] (and ((:word? save) t)
                                ;; a layer whose tokens may overlap holds nodes
                                (or (contains? word-layers (:token/layer t))
                                    (contains? (:exclusive save) (:token/layer t)))))
         apart? (fn [{:token/keys [layer begin end] :as t}]
                  (or (punct-only? nw letter-like t)
                      (and ignored-word? (ignored-word? layer (mapv #(aget nw %) (range begin end))))))
         one-word? (when split-on-space (one-word-fn o wide apart? partitioning))
         {placed :placed made :made}
         (if split-on-space
           (let [typed (let [a (boolean-array (alength nw))]
                         (dotimes [g k]
                           (let [na (new-at g)] (dotimes [j (:n (info g))] (aset a (+ na j) true))))
                         a)]
             (split-spaced-words nw wide placed
                                 ;; only a word is split, so a space typed
                                 ;; in a row splits nothing (see `save-roles`)
                                 {:word? (:word? save)
                                  :joinable? joinable?
                                  :one-word? one-word?
                                  :apart? apart?
                                  :part? #(partitioning (:token/layer %))
                                  :typed? #(aget typed (int %))
                                  :child? #((:child? save) (:token/layer %))
                                  :dealt? (:dealt? save)
                                  :row? #(row? (:token/layer %))}))
           {:placed placed})
         zero-r (when (seq zero) (apply-text-edits (gap-ops gaps) {:text/body old} zero))
         kept (filterv (complement ::gone) placed)
         was-token (let [m (into {} (map (juxt :token/id identity)) wide)] #(m (:token/id %)))
        ;; A line typed before the text's first sentence, one holding a
        ;; letter (anything but whitespace, as `space?` reads it, so not a
        ;; line of only no-break or ideographic spaces or of NEL) before its
        ;; last line break, is a sentence of its own
        ;; (`:heads`): the new text before the first sentence's first letter
        ;; left, whatever the save's shape. When the first sentence goes, the
        ;; next one left stands in its place, so lines typed over whole
        ;; sentences leave it its extent and its annotations. One that loses
        ;; a letter to the edit takes the text instead, as a cut token does.
         in-gap? (fn [i] (let [g (at-or-before i)]
                           (and (>= g 0) (< i (:b (info g))) (<= (:a (info g)) i))))
         letters-of (fn [{:token/keys [begin end]}] (filter #(not (space? (aget o %))) (range begin end)))
         kept-ids (into #{} (map :token/id) kept)
         firsts (keep (fn [{:token/keys [layer id] :as t}]
                        (if (kept-ids id)
                          t
                          (when-let [t2 (first (sort-by :token/begin
                                                        (filter #(and (= layer (:token/layer %)) (kept-ids (:token/id %))) wide)))]
                            (when (not-any? in-gap? (letters-of t2)) t2))))
                      (filter #(and (partitioning (:token/layer %)) (zero? (:token/begin %))
                                    (or (nil? head-layers) (contains? head-layers (:token/layer %))))
                              wide))
         head-end (when-let [t (first firsts)]
                    (let [q (first (remove in-gap? (letters-of t)))]
                      (when q
                        (let [p (+ q (aget shift (inc (at-or-before q))))
                              p (if (neg? (at-or-before q)) q p)
                              prefix (String. nw 0 (int p))
                              m (last (re-seq #"[\s\S]*[\n\r\u0085\u2028\u2029]" prefix))]
                          (when (and m (.anyMatch (.codePoints ^String m)
                                                  (reify java.util.function.IntPredicate (test [_ c] (not (space? c))))))
                            (let [k (cp/cp-count m)]
                             ;; not over a whole word the edit kept (one typed
                             ;; over with the line)
                              (when-not (some #(and (decider-layers (:token/layer %))
                                                    (<= (:token/end %) k))
                                              kept)
                                k)))))))
        ;; the first sentence, and any token reaching over the line (a word
        ;; typed over at its start with it), begin at the first letter after
        ;; the line
         kept (if head-end
                (mapv (fn [t] (if (and (< head-end (:token/end t))
                                       (or (< (:token/begin t) head-end)
                                           (some #(= (:token/id %) (:token/id t)) firsts)))
                                (let [e (:token/end t)
                                      b (loop [x head-end] (if (and (< x e) (space? (aget nw x))) (recur (inc x)) x))]
                                  (assoc t :token/begin (min b (dec e))))
                                t))
                      kept)
                kept)
         heads (when head-end
                 (mapv (fn [{:token/keys [layer]}] {:token/layer layer :token/begin 0 :token/end head-end})
                       (filter #(some (fn [f] (= (:token/id f) (:token/id %))) firsts) kept)))
        ;; the new extent of what old [b, e) holds as its own: its old text
        ;; left and the text typed strictly inside it, or nil
         held (fn [[b e]]
                (let [cut? (fn [g x] (and (>= g 0) (let [{a :a z :b} (info g)] (and (<= a x) (< x z)))))
                      at (fn [x] (let [g (at-or-before x)] (+ x (if (neg? g) 0 (aget shift (inc g))))))
                      first-left (loop [x b] (when (< x e) (let [g (at-or-before x)] (if (cut? g x) (recur (:b (info g))) x))))
                      last-left (loop [x (dec e)] (when (>= x b) (let [g (at-or-before x)] (if (cut? g x) (recur (dec (:a (info g)))) x))))
                      typed (loop [g (inc (at-or-before b)) out []]
                              (if (and (< g k) (< (:a (info g)) e))
                                (recur (inc g) (let [{a :a z :b m :n} (info g)]
                                                 (if (and (< b a) (if (= a z) (< a e) (< z e)) (pos? m))
                                                   (conj out [(new-at g) (+ (new-at g) m)])
                                                   out)))
                                out))
                      xs (cond-> typed first-left (conj [(at first-left) (inc (at last-left))]))]
                  (when (seq xs)
                    ;; off whitespace at an edge that had none
                    (let [x (reduce min (map first xs)) y (reduce max (map second xs))
                          ;; and past a line made a sentence of its own, as
                          ;; every token reaching over it
                          x (if head-end (max x (loop [x head-end] (if (and (< x (alength nw)) (space? (aget nw x))) (recur (inc x)) x))) x)
                          x (if (space? (aget o b)) x (loop [x x] (if (and (< x y) (space? (aget nw x))) (recur (inc x)) x)))
                          y (if (space? (aget o (dec e))) y (loop [y y] (if (and (> y x) (space? (aget nw (dec y)))) (recur (dec y)) y)))]
                      (when (< x y) [x y])))))
         kept (follow-sentences o wide kept heads nw partitioning (:follower? save)
                                held
                                ;; the new text of an insert at old x
                                (fn [x] (let [g (at-or-before x)]
                                          (when (>= g 0)
                                            (let [{a :a z :b m :n} (info g)]
                                              (when (and (= a z x) (pos? m)) [(new-at g) (+ (new-at g) m)]))))))
         {:keys [kept made joins]}
         (if split-on-space
           (join-parted-words wide kept made
                              {:word? joinable?
                               :one-word? one-word?
                               :grows? #(not (or (joinable? %) (partitioning (:token/layer %)) (row? (:token/layer %))))})
           {:kept kept :made made})]
     (cond-> {:text {:text/body new-body}
              ;; a point at the edge of a token of its layer that grew over it
              ;; stays at that edge, so nothing ends up inside another
              :tokens (into kept (pin-points-to-edges tokens kept made (:tokens zero-r)))
              :deleted (into (mapv :token/id (filter ::gone placed)) (:deleted zero-r))}
       (seq heads) (assoc :heads heads)
       ;; the parts of a word split by a typed space (see `split-spaced-words`)
       (seq made) (assoc :made made)
       ;; the words the save made touch (see `join-parted-words`)
       (seq joins) (assoc :joins joins)))))

(defn layer-of
  "A token layer as `layer-roles` reads it, from its `id`, its
  `overlap-mode` as the token layer row has it, its `parent` token layer's
  id or nil, and its parsed `config`."
  [id overlap-mode parent config]
  (let [plaid (get config "plaid")
        rule (ignored-rule config)]
    {:id id
     :overlap-mode overlap-mode
     :parent parent
     :split-on-space (true? (get plaid "splitOnSpace"))
     :role (get plaid "role")
     :letter-like (:letter-like rule)
     :kept-out? (:kept-out? rule)
     :ignored-word? (:ignored-word? rule)}))

(defn layer-roles
  "What each token layer of a text is to a body save, from `layers`, each
  `{:id :overlap-mode :parent :split-on-space :role :letter-like :kept-out?
  :ignored-word?}` (see `layer-of`, `:overlap-mode` as the token layer row has it, `:parent` its parent token
  layer's id or nil, `:split-on-space` whether its config sets
  `splitOnSpace`, `:role` its `config.plaid.role`, `:letter-like` the code
  points its ignored-tokens rule calls letter-like, see
  `ignored-rule`). Besides those settings nothing but the layers'
  shape is read, so a layer any app or script made takes an edit the same
  way.
  - `:partitioning`: the partition layers (sentences).
  - `:deciders`: the word layers, which decide where typed text goes (see
    `apply-plain-gaps`): a layer that forbids overlap and has a parent, or
    has a layer nested under it (words a script made on a root layer, with
    morphemes under them), and is not nested under another such layer (a
    syntactic word layer under the words follows them, it does not decide).
  - `:children`: the layers nested under a deciding layer at any depth
    (morphemes, syntactic words), which keep to their words.
  - `:exclusive`: the layers that forbid overlap.
  - `:split-on-space`: whether a layer of the text sets `splitOnSpace`,
    which then holds for every word of the text: a typed space splits it
    and a deleted one joins it to its neighbour.
  - `:dealt`: the children of role `syntactic-word`, the words of a
    multi-word token, whose tokens as long as a word a typed space splits
    go one to each part in order (see `split-spaced-words`). Every other
    child's tokens are placed by where they stand.
  - `:head-layers`: the partitions a line typed before the first sentence
    is made a sentence of (see `apply-plain-gaps`): those the words are
    nested under, else the text's one partition layer, else none. A second
    partition (a document's one token, paragraphs) is never split.
  - `:letter-like`: the code points any layer of the text calls
    letter-like, which are letters to the punctuation rule (see `punct?`)
    on every layer of the text.
  - `:kept-out?`: whether a code point is one a deciding layer's
    ignored-tokens rule leaves out of a word (see `ignored-rule`), which
    then stays out of a word it is typed against (see `apply-plain-gaps`),
    or nil when no deciding layer has a rule.
  - `:ignored-word?`: called with a layer and code points, whether that
    layer's ignored-tokens rule ignores the word they spell, which then
    joins no other (see `join-parted-words`)."
  [layers]
  (let [parent-of (into {} (map (juxt :id :parent)) layers)
        parents (into #{} (keep :parent) layers)
        word-layers (into #{}
                          (comp (filter #(and (= "non-overlapping" (:overlap-mode %))
                                              (or (some? (:parent %)) (parents (:id %)))))
                                (map :id))
                          layers)
        ;; whether a layer's parent chain, past the layer itself, reaches one
        ;; in `xs`
        under? (fn [xs id] (loop [id (parent-of id) seen #{}]
                             (cond (nil? id) false
                                   (xs id) true
                                   (seen id) false
                                   :else (recur (parent-of id) (conj seen id)))))
        deciders (into #{} (remove #(under? word-layers %)) word-layers)
        partitioning (into #{} (comp (filter #(= "partitioning" (:overlap-mode %))) (map :id)) layers)
        heads (into #{} (filter (fn [p] (some #(under? #{p} %) deciders))) partitioning)]
    {:partitioning partitioning
     :head-layers (cond (seq heads) heads
                        (= 1 (count partitioning)) partitioning
                        :else #{})
     :deciders deciders
     :children (into #{} (filter #(under? deciders %)) (keys parent-of))
     :dealt (into #{}
                  (comp (filter #(and (= "syntactic-word" (:role %)) (under? deciders (:id %))))
                        (map :id))
                  layers)
     :exclusive (into #{} (comp (filter #(= "non-overlapping" (:overlap-mode %))) (map :id)) layers)
     :split-on-space (boolean (some :split-on-space layers))
     :letter-like (let [ls (remove #(and (set? %) (empty? %)) (keep :letter-like layers))]
                    (cond (empty? ls) #{}
                          (every? set? ls) (into #{} cat ls)
                          :else (fn [c] (boolean (some #(% c) ls)))))
     :kept-out? (let [ps (keep #(when (deciders (:id %)) (:kept-out? %)) layers)]
                  (cond (empty? ps) nil
                        (= 1 (count ps)) (first ps)
                        :else (fn [c] (boolean (some #(% c) ps)))))
     :ignored-word? (let [by-layer (into {} (keep (fn [l] (when-let [f (:ignored-word? l)] [(:id l) f]))) layers)]
                      (fn [layer cps] (boolean (when-let [f (by-layer layer)] (f cps)))))}))
