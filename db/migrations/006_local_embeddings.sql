-- Embeddings now come from a multilingual model run on the pipeline runner (384 numbers, free, no daily cap).
-- Old 768-number vectors can't be compared with the new ones, so they are dropped; old stories simply age out.
drop index if exists articles_embedding_idx;
alter table articles drop column if exists embedding;
alter table articles add column embedding vector(384);
create index articles_embedding_idx on articles using hnsw (embedding vector_cosine_ops);
alter table stories drop column if exists centroid;
alter table stories add column centroid vector(384);
