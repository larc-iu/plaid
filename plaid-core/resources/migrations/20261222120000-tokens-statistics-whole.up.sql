-- The tokens table's planner statistics are read whole, not sampled
-- (`tables-analysed-whole` in plaid.server.sql): a sample describes the
-- first, often tiny, documents of the server, and a search for two words
-- side by side then took 4 to 16 s on 22,500 words, against 0.2 s.
-- Statistics taken before were sampled, and the refresh takes a table again
-- only when it has grown tenfold, so they are taken whole here, once, before
-- the server answers anyone (2.8 s for 2.3 million tokens in memory, 12 s
-- read from disk). A table with no rows gets no statistics.
ANALYZE tokens;
