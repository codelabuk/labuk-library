import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.labuk.labukdb.cli.LabukDbCli;
import com.labuk.labukdb.core.log.Compactor;
import com.labuk.labukdb.core.log.TableMerger;
import com.labuk.labukdb.core.log.Vacuum;
import com.labuk.labukdb.flight.LabukDbFlightProducer;
import org.apache.arrow.flight.Action;
import org.apache.arrow.flight.CallStatus;
import org.apache.arrow.flight.FlightServer;
import org.apache.arrow.flight.FlightStream;
import org.apache.arrow.flight.Location;
import org.apache.arrow.flight.PutResult;
import org.apache.arrow.flight.Result;
import org.apache.arrow.memory.BufferAllocator;
import org.apache.arrow.memory.RootAllocator;
import org.apache.arrow.vector.VectorSchemaRoot;
import org.apache.arrow.vector.util.VectorSchemaRootAppender;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * labukDB's Flight server bound to this machine only (the stock app listens on every interface), with two additions the stock
 * server does not offer remotely: labukDB's SQL layer and its table maintenance as actions, and MERGE as a kind of write.
 */
public class LocalServer {
    private static final ObjectMapper JSON = new ObjectMapper();

    private static final class Library extends LabukDbFlightProducer {
        private final BufferAllocator allocator;

        Library(BufferAllocator allocator) {
            super(allocator);
            this.allocator = allocator;
        }

        /** "sql", "trace", "compact" or "vacuum", each with a small JSON body. Answers with one block of text. */
        @Override
        public void doAction(CallContext context, Action action, StreamListener<Result> listener) {
            try {
                JsonNode body = JSON.readTree(action.getBody());
                String answer = switch (action.getType()) {
                    case "sql" -> sql(body);
                    case "trace" -> trace(body);
                    case "compact" -> String.valueOf(new Compactor().compact(Path.of(body.get("table").asText()), strings(body.get("partition")), allocator));
                    case "vacuum" -> String.valueOf(new Vacuum().vacuum(Path.of(body.get("table").asText()), Duration.ofDays(body.get("days").asLong())).size());
                    case "memory" -> String.valueOf(allocator.getAllocatedMemory());
                    default -> throw new IllegalArgumentException("Unknown action " + action.getType());
                };
                listener.onNext(new Result(answer.getBytes(StandardCharsets.UTF_8)));
                listener.onCompleted();
            } catch (Throwable e) { // an engine bug must reach the caller as an error, not close the server
                e.printStackTrace();
                listener.onError(CallStatus.INTERNAL.withDescription(e.getClass().getSimpleName() + ": " + e.getMessage()).toRuntimeException());
            }
        }

        /** The SQL layer lives in labukDB's command line tool, which prints its rows, so the print-out is what is returned. */
        private static synchronized String sql(JsonNode body) throws Exception {
            List<String> args = new ArrayList<>(List.of("query", "--sql", body.get("sql").asText()));
            if (body.hasNonNull("version")) {
                args.addAll(List.of("--version", body.get("version").asText()));
            }
            PrintStream screen = System.out;
            ByteArrayOutputStream printed = new ByteArrayOutputStream();
            System.setOut(new PrintStream(printed, true, StandardCharsets.UTF_8));
            try {
                LabukDbCli.main(args.toArray(String[]::new));
            } finally {
                System.out.flush();
                System.setOut(screen);
            }
            return printed.toString(StandardCharsets.UTF_8);
        }

        /** The same as "sql", with every step written down. Holds the same lock, so no other query is mixed in. */
        private static synchronized String trace(JsonNode body) throws Exception {
            return Watch.trace(JSON, () -> sql(body));
        }

        /** A write whose command holds "mergeKeys" is an upsert by those columns; every other write is labukDB's own append. */
        @Override
        public Runnable acceptPut(CallContext context, FlightStream stream, StreamListener<PutResult> ack) {
            JsonNode command;
            try {
                command = JSON.readTree(stream.getDescriptor().getCommand());
            } catch (Exception e) {
                return super.acceptPut(context, stream, ack);
            }
            if (!command.hasNonNull("mergeKeys")) {
                return super.acceptPut(context, stream, ack);
            }
            return () -> {
                VectorSchemaRoot rows = null;
                try {
                    List<String> keys = new ArrayList<>();
                    command.get("mergeKeys").forEach(k -> keys.add(k.asText()));
                    while (stream.next()) {
                        if (rows == null) {
                            rows = VectorSchemaRoot.create(stream.getRoot().getSchema(), allocator);
                            rows.allocateNew();
                        }
                        VectorSchemaRootAppender.append(rows, stream.getRoot());
                    }
                    boolean delete = command.path("delete").asBoolean();
                    if (rows != null && rows.getRowCount() > 0) {
                        new TableMerger().merge(Path.of(command.get("tableRoot").asText()), strings(command.get("partitionValues")), keys,
                                delete ? null : rows, null, delete ? rows : null, allocator);
                    }
                    ack.onNext(PutResult.empty());
                    ack.onCompleted();
                } catch (Throwable e) {
                    e.printStackTrace();
                    ack.onError(CallStatus.INTERNAL.withDescription(e.getClass().getSimpleName() + ": " + e.getMessage()).toRuntimeException());
                } finally {
                    if (rows != null) {
                        rows.close();
                    }
                }
            };
        }

        private static Map<String, String> strings(JsonNode node) {
            return node == null || node.isNull() ? Map.of() : JSON.convertValue(node, JSON.getTypeFactory().constructMapType(Map.class, String.class, String.class));
        }
    }

    public static void main(String[] args) throws Exception {
        int port = Integer.parseInt(args[0]);
        RootAllocator allocator = new RootAllocator();
        FlightServer server = FlightServer.builder(allocator,
                Location.forGrpcInsecure("127.0.0.1", port), new Library(allocator)).build();
        server.start();
        System.out.println("labukdb ready on 127.0.0.1:" + port);
        // Parent closes our stdin when it exits; stop with it.
        while (System.in.read() != -1) { }
        server.close();
        System.exit(0);
    }
}
