(ns plaid.server.events-test
  (:require [clojure.core.async :as async]
            [clojure.test :refer [deftest is]]
            [plaid.server.events :as events]))

(deftest full-event-buffer-reports-the-drop
  (let [bus (async/chan 1)]
    (try
      (reset! events/event-bus-drop-count 0)
      (with-redefs [events/event-bus bus]
        (is (true? (#'events/offer-event! {:n 1} :test)))
        (is (false? (#'events/offer-event! {:n 2} :test)))
        (is (= 1 @events/event-bus-drop-count))
        (is (= {:n 1} (async/poll! bus))
            "The full fixed buffer retains the queued event"))
      (finally
        (async/close! bus)
        (reset! events/event-bus-drop-count 0)))))

(deftest unregister-client-updates-and-prunes-atomically
  (let [registry (atom {:project #{:first :second}})]
    (with-redefs [events/client-registry registry]
      (events/unregister-client! :project :first)
      (is (= #{:second} (events/get-project-clients :project)))
      (events/unregister-client! :project :second)
      (is (not (contains? @registry :project))))))

(deftest an-operation-names-no-document-of-another-project
  (let [event {:event/type :audit-log
               :audit/ops [{:op/type "document:update" :op/project "p" :op/document "d"}]}
        op-for (fn [pid] (-> (events/for-project event pid) :audit/ops first))]
    (is (= "d" (:op/document (op-for "p"))))
    (is (nil? (:op/document (op-for "q"))))
    (is (nil? (:op/project (op-for "q"))))))
