"""Search by words and by meaning, topic-to-page matching and concept pages."""
import math
import re
from collections import Counter

from . import semantic
from .db import fts_query, rows

STOP = set("""a about above actually after again all also always am an and any are as at back basically be because been
before being below between both but by can case come could did different do does doing done down during each either else
even every example few first for from get give go going good got great guess had has have having he her here him his how
however i if in into is it its just kind know last let like little ll look lot made make many may maybe me mean mentioned
might more most much must my need new next no not now obviously of off ok okay on once one only or other our out over own
part pretty probably put quite re really right run said same say see should show simple simply so some something sort
specific still such take than that the their them then there these they thing things think this those through time to too
two um uh under until up us use used using usually ve very want was way we well were what when where which while who why
will with without work would yeah yes you your s t d m nice cool hello welcome thanks thank music today everyone session
talk video question questions slide slides start stuff people gonna wanna""".split())

# Concept -> (shelf, search query). Edit freely; pages are built live from the index.
CONCEPTS = {
    "Transaction log": ("Delta & lakehouse", '"transaction log"'),
    "Checkpoint files": ("Delta & lakehouse", 'checkpoint "delta log"'),
    "ACID transactions": ("Delta & lakehouse", 'ACID transactions'),
    "Optimistic concurrency control": ("Delta & lakehouse", '"optimistic concurrency"'),
    "Time travel": ("Delta & lakehouse", '"time travel"'),
    "File compaction": ("Delta & lakehouse", 'compaction "small files"'),
    "Vacuum": ("Delta & lakehouse", 'vacuum retention files'),
    "Z-ordering": ("Delta & lakehouse", '"z order"'),
    "Schema evolution": ("Delta & lakehouse", '"schema evolution"'),
    "Table cloning": ("Delta & lakehouse", '"shallow clone"'),
    "Medallion architecture": ("Delta & lakehouse", 'bronze silver gold'),
    "Change data capture": ("Delta & lakehouse", '"change data capture"'),
    "Table partitioning": ("Spark", 'partition pruning'),
    "Shuffle": ("Spark", 'shuffle partitions stages'),
    "Data skew": ("Spark", 'skew join keys'),
    "Broadcast join": ("Spark", '"broadcast" "hash join"'),
    "Catalyst optimizer": ("Spark", 'catalyst optimizer plan'),
    "Structured Streaming": ("Spark", '"structured streaming"'),
    "RDDs": ("Spark", 'rdd transformations'),
    "Caching and persistence": ("Spark", 'spark persist cache storage'),
    "User-defined functions": ("Spark", 'udf spark'),
    "Watermarks": ("Streaming", 'watermark "event time"'),
    "Exactly-once delivery": ("Streaming", '"exactly once"'),
    "Consumer groups": ("Streaming", '"consumer group" rebalance'),
    "Log compaction in Kafka": ("Streaming", '"log compaction"'),
    "Event time windows": ("Streaming", 'tumbling window "event time"'),
    "Backpressure": ("Streaming", 'backpressure'),
    "Partitions and replicas": ("Streaming", 'kafka partition replica leader'),
    "Stream-table joins": ("Streaming", 'ktable kstream join'),
    "Schema registry": ("Streaming", '"schema registry" avro'),
    "Savepoints and checkpoints": ("Streaming", 'flink checkpoint state'),
    "Delivery acknowledgements": ("Streaming", 'producer acks broker'),
    "Relational model": ("Databases", 'relational model keys relation'),
    "Grouping and aggregation": ("Databases", '"group by" having aggregate'),
    "Subqueries": ("Databases", 'correlated subquery'),
    "LSM trees": ("Databases", 'memtable SSTable'),
    "B-trees": ("Databases", '"b tree" pages split'),
    "Write-ahead log": ("Databases", '"write ahead log"'),
    "MVCC": ("Databases", 'multiversion concurrency'),
    "Isolation levels": ("Databases", '"isolation level" serializable'),
    "Bloom filters": ("Databases", '"bloom filter"'),
    "Secondary indexes": ("Databases", '"secondary index"'),
    "Sharding": ("Databases", 'sharding shard key'),
    "Normalization": ("Databases", 'normalization "third normal form"'),
    "Locking and deadlocks": ("Databases", 'deadlock locks transaction'),
    "Columnar storage": ("Query engines", 'parquet column oriented'),
    "Query optimization": ("Query engines", 'optimizer cardinality plan'),
    "Vectorized execution": ("Query engines", 'vectorized execution query cpu'),
    "Window functions": ("Query engines", '"window function"'),
    "Join algorithms": ("Query engines", '"hash join"'),
    "Parallel query execution": ("Query engines", 'parallelism operators cores query'),
    "Consistent hashing": ("Distributed systems", '"consistent hashing"'),
    "Quorums": ("Distributed systems", 'quorum reads writes replicas'),
    "Consensus": ("Distributed systems", 'consensus leader raft'),
    "Replication lag": ("Distributed systems", '"replication lag"'),
    "Vector clocks": ("Distributed systems", '"vector clocks"'),
    "Idempotency": ("Distributed systems", 'idempotent retry'),
    "Actor model": ("System design", '"actor model"'),
    "Load balancing": ("System design", '"load balancer"'),
    "Caching": ("System design", 'caching cache'),
    "CAP theorem": ("System design", 'cap theorem consistency availability'),
    "Microservices": ("System design", 'microservices'),
    "Event sourcing": ("System design", '"event sourcing"'),
    "Message queues": ("System design", 'message queue broker consumers'),
    "Batch or stream processing": ("System design", 'batch stream processing latency'),
    "ETL and ELT": ("Data engineering", 'etl elt pipeline'),
    "Data quality": ("Data engineering", '"data quality"'),
    "Data governance": ("Data engineering", '"data governance"'),
    "Data lineage": ("Data engineering", '"data lineage"'),
    "Unity Catalog": ("Data engineering", '"unity catalog"'),
    "Data mesh": ("Data engineering", '"data mesh"'),
    "Slowly changing dimensions": ("Data engineering", '"slowly changing"'),
    "Star schema": ("Data engineering", '"star schema" dimension'),
    "DAG scheduling": ("Orchestration", 'DAG schedule airflow'),
    "Backfilling": ("Orchestration", 'backfill airflow'),
    "HDFS": ("Hadoop", 'hdfs namenode datanode'),
    "YARN": ("Hadoop", 'yarn resourcemanager'),
    "MapReduce": ("Hadoop", 'mapreduce mapper reducer'),
    "Hive and its metastore": ("Hadoop", 'hive metastore'),
    "High availability": ("Hadoop", 'namenode standby failover'),
    "Containers": ("DevOps & Kubernetes", 'container image docker'),
    "Kubernetes pods": ("DevOps & Kubernetes", 'kubernetes pod'),
    "Deployments and rollouts": ("DevOps & Kubernetes", 'deployment rolling update replicas'),
    "Kubernetes services": ("DevOps & Kubernetes", 'kubernetes service clusterip'),
    "Autoscaling": ("DevOps & Kubernetes", 'autoscaling'),
    "CI/CD": ("DevOps & Kubernetes", '"continuous integration"'),
    "Monitoring": ("DevOps & Kubernetes", 'prometheus metrics monitoring'),
    "Generators": ("Python", 'generator yield iterator'),
    "Decorators": ("Python", 'decorator function wrapper'),
    "Context managers": ("Python", '"context manager"'),
    "Global interpreter lock": ("Python", '"global interpreter lock"'),
    "Async programming": ("Python", 'asyncio coroutine'),
    "Type hints": ("Python", 'type hint function'),
    "Special methods": ("Python", '"special methods"'),
    "File permissions": ("Linux", 'chmod permissions owner'),
    "Processes and signals": ("Linux", 'process signal kill'),
    "Shell scripting": ("Linux", 'bash script variables'),
    "Services and systemd": ("Linux", 'systemctl service'),
    "Disk and file systems": ("Linux", 'mount filesystem disk'),
    "Gradient descent": ("Machine learning", '"gradient descent" "learning rate"'),
    "Overfitting": ("Machine learning", 'overfitting regularization'),
    "Cross-validation": ("Machine learning", '"cross validation"'),
    "Precision and recall": ("Machine learning", 'precision recall'),
    "Decision trees and forests": ("Machine learning", '"random forest"'),
    "Clustering": ("Machine learning", '"k means" clustering'),
    "Dimensionality reduction": ("Machine learning", '"principal component"'),
    "Bayesian inference": ("Machine learning", 'bayesian posterior prior'),
    "Convolutional networks": ("Machine learning", 'convolutional layer filters'),
    "Recurrent networks": ("Machine learning", 'lstm recurrent'),
    "Attention": ("Generative AI", '"self attention" transformer'),
    "Embeddings": ("Generative AI", 'embedding vectors similarity'),
    "Tokenization": ("Generative AI", 'tokenizer tokens vocabulary'),
    "Retrieval-augmented generation": ("Generative AI", '"retrieval augmented"'),
    "Fine-tuning": ("Generative AI", '"fine tuning" pretrained'),
    "LoRA": ("Generative AI", 'lora adapters'),
    "Prompt engineering": ("Generative AI", 'prompt "few shot"'),
    "AI agents": ("Generative AI", 'agent tools llm'),
    "Quantization": ("Generative AI", 'quantization bit precision'),
    "Generative adversarial networks": ("Generative AI", 'generator discriminator'),
    "Diffusion models": ("Generative AI", 'diffusion denoising noise'),
    "Feature stores": ("MLOps", '"feature store"'),
    "Model drift": ("MLOps", 'drift monitoring model'),
    "Model serving": ("MLOps", 'model serving endpoint inference'),
    "Experiment tracking": ("MLOps", 'mlflow experiment tracking'),
    "ML pipelines": ("MLOps", 'kubeflow pipeline'),
}


REREAD = 24  # how many candidates the second model reads; about a second on this computer
WEAK = -3  # nothing scoring above this means the books do not really cover the question
_recent = {}


def slugify(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def search_pages(con, query, limit=20, book=None, shelf=None, offset=0):
    """Pages holding every term first; if there are few, pages holding any of them."""
    out, seen = [], set()
    for joiner in (" ", " OR "):
        q = fts_query(query, joiner)
        if not q:
            return []
        sql = """select p.book_id, p.page, b.title, b.shelf,
                 snippet(pages,0,'\x01','\x02',' … ',36) snippet,
                 bm25(pages) * (case p.kind when 'index' then 0.2 else 1 end) score
                 from pages p join books b on b.id=p.book_id where pages match ?"""
        args = [q]
        if book:
            sql, args = sql + " and p.book_id=?", args + [book]
        if shelf:
            sql, args = sql + " and b.shelf=?", args + [shelf]
        for r in rows(con, sql + " order by score limit ? offset ?", *args, limit, offset):
            if (r["book_id"], r["page"]) not in seen:
                seen.add((r["book_id"], r["page"]))
                out.append(r)
        if len(out) >= min(limit, 5) or " OR " not in fts_query(query, " OR "):
            break
    return out[:limit]


def blend(*lists, k=30):
    """Merge rankings by position, since word scores and similarities are on different scales."""
    total = Counter()
    for found in lists:
        for place, key in enumerate(found):
            total[key] += 1 / (k + place)
    return [key for key, _ in total.most_common()]


def reread(con, question, keys, parts):
    """Order pages by reading each one's best passage next to the question. Returns [(key, score)]."""
    stems = [w[:6] for w in re.findall(r"\w+", question.lower()) if w not in STOP]
    name, texts = {}, []
    for key in keys:
        page = semantic.page_of(con, key)
        name[key[0]] = name.get(key[0]) or semantic.labels(con, key[0], page["title"])
        split = semantic.passages(page["body"])
        part = parts.get(key)
        if part is None:
            part = max(range(len(split)), key=lambda i: sum(split[i].lower().count(s) for s in stems))
        texts.append(f"{name[key[0]](key[1])}\n{split[part]}")
    return sorted(zip(keys, semantic.judge(question, texts)), key=lambda x: -x[1]) if keys else []


def search(con, query, limit=20, book=None, shelf=None, meaning=None):
    """Words and meaning together. A "quoted phrase" asks for those exact words, so it skips meaning."""
    if not semantic.usable(con) or (meaning is None and '"' in query):
        return search_pages(con, query, limit, book, shelf)
    asked = (semantic.index(con)["stamp"], query, limit, book, shelf, meaning)
    if asked in _recent:
        return _recent[asked]
    question = meaning or query
    words = {(r["book_id"], r["page"]): r for r in search_pages(con, query, 40, book, shelf)}
    parts = {(b, p): n for b, p, n, _ in semantic.nearest(con, semantic.question(question), 40, book, shelf)}
    keys = blend(list(words), list(parts))
    ranked = reread(con, question, keys[:REREAD], parts)
    out = []
    for key, score in (ranked + [(k, None) for k in keys[REREAD:]])[:limit]:
        hit = words.get(key)
        if not hit:  # found by meaning alone, so there are no words to mark; show the passage itself
            r = semantic.page_of(con, key)
            text = semantic.passages(r["body"])[parts[key]].split()
            hit = {"book_id": key[0], "page": key[1], "title": r["title"], "shelf": r["shelf"],
                   "snippet": " ".join(text[:40]) + (" …" if len(text) > 40 else "")}
        out.append(hit | {"by": "words" if key in words else "meaning", "score": score})
    if len(_recent) > 200:
        _recent.clear()
    _recent[asked] = out
    return out


def search_videos(con, query, limit=12):
    q = fts_query(query)
    if not q:
        return []
    return rows(con, """select t.video_id, t.start, v.title,
        snippet(transcript,0,'\x01','\x02',' … ',30) snippet
        from transcript t join videos v on v.id=t.video_id
        where transcript match ? and v.hidden is null order by bm25(transcript) limit ?""", q, limit)


def key_terms(con, text, n=9):
    """Words that are frequent in this passage but rare across the whole library."""
    words = [w for w in re.findall(r"[a-z][a-z0-9]{2,}", text.lower()) if w not in STOP]
    total = con.execute("select count(*) from pages").fetchone()[0] or 1
    scored = []
    for w, tf in Counter(words).items():
        df = con.execute("select count(*) from pages where pages match ?", (f'"{w}"',)).fetchone()[0] if tf > 1 else 0
        if df >= 8:
            scored.append((math.sqrt(tf) * math.log(total / df), w))
    return [w for _, w in sorted(scored, reverse=True)[:n]]


LEAVE_OUT = ("SoftSkills", "Interview Questions")


def match_topic(con, title, text, terms, limit=5, per_book=2):
    """Best book pages for part of a talk: shared vocabulary and similar meaning, spread over several books."""
    by_words = match_pages(con, terms, re.findall(r"\w+", title.lower()), 40, 40) or match_pages(con, terms, (), 40, 40)
    words = {(p["book_id"], p["page"]): p for p in by_words}
    parts = {}
    if semantic.usable(con):
        parts = {(b, p): n for b, p, n, _ in semantic.nearest(con, semantic.gist(f"{title}. {text}"), 40, skip=LEAVE_OUT)}
    used, out = Counter(), []
    for key in blend(list(words), list(parts)):
        if used[key[0]] >= per_book:
            continue
        page = words.get(key) or semantic.page_of(con, key)
        if page.get("kind", "body") == "body":
            used[key[0]] += 1
            out.append(page | {"part": parts.get(key), "shared": key in words})
        if len(out) == limit:
            break
    return out


def match_pages(con, terms, title_terms=(), limit=5, per_book=2):
    """Pages sharing a topic's distinctive words."""
    if not terms:
        return []
    q = fts_query(" ".join(terms), " OR ")
    anchor = [t for t in title_terms if t not in STOP and len(t) > 2]
    if anchor:
        q = f"({q}) AND ({fts_query(' '.join(anchor), ' OR ')})"
    found = rows(con, """select p.book_id, p.page, b.title, b.shelf, p.body from pages p
        join books b on b.id=p.book_id where pages match ? and p.kind='body'
        and b.shelf not in (?,?)
        order by bm25(pages) limit 40""", q, *LEAVE_OUT)
    used, out = Counter(), []
    for r in found:
        if used[r["book_id"]] < per_book:
            used[r["book_id"]] += 1
            out.append(r)
        if len(out) == limit:
            break
    return out


def best_passage(body, terms, size=70):
    """The stretch of a page that mentions the most topic terms."""
    words = body.split()
    stems = [t[:6] for t in terms]
    hits = [any(w.lower().lstrip("(“\"'").startswith(s) for s in stems) for w in words]
    best = max(range(0, max(1, len(words) - size + 1), 8), key=lambda i: sum(hits[i:i + size]))
    text = " ".join(words[best:best + size])
    return ("… " if best else "") + text + (" …" if best + size < len(words) else "")


def concept_list(con, studies):
    tagged = Counter(c for s in studies for sec in s["sections"] for c in sec["concepts"])
    out = []
    for name, (group, query) in CONCEPTS.items():
        q = fts_query(query)
        pages, books = con.execute(
            "select count(*), count(distinct book_id) from pages where pages match ? and kind='body'", (q,)).fetchone()
        out.append({"name": name, "slug": slugify(name), "group": group, "pages": pages,
                    "books": books, "studied": tagged[slugify(name)]})
    return out


def concept(con, slug, studies):
    name = next((n for n in CONCEPTS if slugify(n) == slug), None)
    if not name:
        return None
    group, query = CONCEPTS[name]

    def pages_for(q):
        return {(r[0], r[1]) for r in con.execute(
            "select book_id,page from pages where pages match ? and kind='body' order by bm25(pages) limit 400",
            (fts_query(q),))}
    mine = pages_for(query)
    near = []
    for other, (_, q) in CONCEPTS.items():
        if other != name:
            theirs = pages_for(q)
            shared = len(mine & theirs)
            if shared:
                near.append({"name": other, "slug": slugify(other), "shared": shared,
                             "score": shared / math.sqrt(len(mine) * len(theirs))})
    near.sort(key=lambda r: -r["score"])
    in_studies = [{"slug": s["slug"], "study": s["title"], "section": sec["title"], "start": sec["start"], "index": i}
                  for s in studies for i, sec in enumerate(s["sections"]) if slug in sec["concepts"]]
    return {"name": name, "slug": slug, "group": group, "query": query,
            "pages": search(con, query, 12, meaning=name), "videos": search_videos(con, query, 8),
            "related": near[:7], "studies": in_studies}
