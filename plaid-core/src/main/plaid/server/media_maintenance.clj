(ns plaid.server.media-maintenance
  "Lifecycle-bound cleanup of the bytes of deleted files, and of envelopes
  nothing names."
  (:require [mount.core :refer [defstate]]
            [plaid.media.storage :as media]
            [plaid.server.sql :refer [datasource]]))

(defstate media-maintenance
  :start (do
           (media/sweep-orphaned-media! datasource :startup)
           true)
  :stop (when datasource
          (media/sweep-orphaned-media! datasource :shutdown)))
