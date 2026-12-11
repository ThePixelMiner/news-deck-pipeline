-- Embeddings now come from LaBSE run on the pipeline runner (768 numbers, free, no daily cap, Tamil + English
-- in one space). Old Gemini vectors live in a different space, so they are cleared; old stories simply age out.
update articles set embedding = null;
update stories set centroid = null;
