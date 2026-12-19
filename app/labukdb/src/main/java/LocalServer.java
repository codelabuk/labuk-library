import com.labuk.labukdb.flight.LabukDbFlightProducer;
import org.apache.arrow.flight.FlightServer;
import org.apache.arrow.flight.Location;
import org.apache.arrow.memory.RootAllocator;

/** labukDB's Flight server bound to this machine only (the stock app listens on every interface). */
public class LocalServer {
    public static void main(String[] args) throws Exception {
        int port = Integer.parseInt(args[0]);
        RootAllocator allocator = new RootAllocator();
        FlightServer server = FlightServer.builder(allocator,
                Location.forGrpcInsecure("127.0.0.1", port), new LabukDbFlightProducer(allocator)).build();
        server.start();
        System.out.println("labukdb ready on 127.0.0.1:" + port);
        // Parent closes our stdin when it exits; stop with it.
        while (System.in.read() != -1) { }
        server.close();
        System.exit(0);
    }
}
