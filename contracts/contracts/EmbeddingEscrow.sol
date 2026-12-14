// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title EmbeddingEscrow
/// @notice Escrow for browser embedding jobs. A requester funds a job once with an exact
///         deposit (rowCount * unitPrice). Before the deadline the requester settles once with
///         per-provider accepted counts; the contract credits providers and returns the unused
///         balance to the requester as credit. At or after the deadline anyone can close an open
///         job and credit the full deposit back to the requester. Everyone withdraws credits
///         separately (pull payments).
/// @dev    The contract enforces arithmetic only. It relies on the requester for honest counts:
///         a requester who never settles can let the job expire and recover the full deposit.
contract EmbeddingEscrow {
    enum Status {
        None,
        Open,
        Settled,
        Refunded
    }

    struct Job {
        address requester;
        uint64 deadline;
        uint32 rowCount;
        Status status;
        uint256 unitPrice;
        uint256 deposit;
        bytes32 manifestHash;
        address[] providers;
    }

    uint32 public constant MAX_ROWS = 1000;

    mapping(bytes32 => Job) private jobs;
    mapping(address => uint256) public credits;

    uint256 private locked = 1;

    event JobFunded(
        bytes32 indexed jobId,
        address indexed requester,
        address[] providers,
        uint32 rowCount,
        uint256 unitPrice,
        bytes32 manifestHash,
        uint64 deadline,
        uint256 deposit
    );
    event JobSettled(
        bytes32 indexed jobId,
        uint32[] acceptedCounts,
        bytes32 receiptHash,
        uint256 paidToProviders,
        uint256 returnedToRequester
    );
    event JobRefunded(bytes32 indexed jobId, address indexed caller, uint256 amount);
    event Withdrawn(address indexed account, uint256 amount);

    error JobExists();
    error JobNotOpen();
    error BadProviders();
    error BadRowCount();
    error BadUnitPrice();
    error BadDuration();
    error BadDeposit();
    error NotRequester();
    error Expired();
    error NotExpired();
    error BadCounts();
    error NothingToWithdraw();
    error TransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        if (locked != 1) revert Reentrancy();
        locked = 2;
        _;
        locked = 1;
    }

    /// @param jobId         Coordinator draft identifier (bytes32), unique per job.
    /// @param providers     One or two distinct, non-zero provider wallets, frozen at funding.
    /// @param rowCount      Number of passages (1..1000).
    /// @param unitPrice     Fixed price per accepted text, in wei.
    /// @param manifestHash  Hash of the job manifest (rows, model revision, settings).
    /// @param durationSeconds 600, 1200 or 1800 (10, 20 or 30 minutes).
    function fundJob(
        bytes32 jobId,
        address[] calldata providers,
        uint32 rowCount,
        uint256 unitPrice,
        bytes32 manifestHash,
        uint64 durationSeconds
    ) external payable {
        if (jobs[jobId].status != Status.None) revert JobExists();
        uint256 n = providers.length;
        if (n == 0 || n > 2) revert BadProviders();
        for (uint256 i = 0; i < n; i++) {
            if (providers[i] == address(0)) revert BadProviders();
        }
        if (n == 2 && providers[0] == providers[1]) revert BadProviders();
        if (rowCount == 0 || rowCount > MAX_ROWS) revert BadRowCount();
        if (unitPrice == 0) revert BadUnitPrice();
        if (durationSeconds != 600 && durationSeconds != 1200 && durationSeconds != 1800) revert BadDuration();
        uint256 deposit = uint256(rowCount) * unitPrice;
        if (msg.value != deposit) revert BadDeposit();

        uint64 deadline = uint64(block.timestamp) + durationSeconds;
        Job storage job = jobs[jobId];
        job.requester = msg.sender;
        job.deadline = deadline;
        job.rowCount = rowCount;
        job.status = Status.Open;
        job.unitPrice = unitPrice;
        job.deposit = deposit;
        job.manifestHash = manifestHash;
        job.providers = providers;

        emit JobFunded(jobId, msg.sender, providers, rowCount, unitPrice, manifestHash, deadline, deposit);
    }

    /// @notice Requester approves accepted counts (aligned with the funded provider order).
    function settle(bytes32 jobId, uint32[] calldata acceptedCounts, bytes32 receiptHash) external {
        Job storage job = jobs[jobId];
        if (job.status != Status.Open) revert JobNotOpen();
        if (msg.sender != job.requester) revert NotRequester();
        if (block.timestamp >= job.deadline) revert Expired();
        uint256 n = job.providers.length;
        if (acceptedCounts.length != n) revert BadCounts();

        uint256 total;
        for (uint256 i = 0; i < n; i++) {
            total += acceptedCounts[i];
        }
        if (total > job.rowCount) revert BadCounts();

        job.status = Status.Settled;
        uint256 paid;
        for (uint256 i = 0; i < n; i++) {
            uint256 amount = uint256(acceptedCounts[i]) * job.unitPrice;
            if (amount > 0) {
                credits[job.providers[i]] += amount;
                paid += amount;
            }
        }
        uint256 remainder = job.deposit - paid;
        if (remainder > 0) credits[job.requester] += remainder;

        emit JobSettled(jobId, acceptedCounts, receiptHash, paid, remainder);
    }

    /// @notice At or after the deadline anyone can close an open job; the full deposit is
    ///         credited to the requester.
    function refundExpired(bytes32 jobId) external {
        Job storage job = jobs[jobId];
        if (job.status != Status.Open) revert JobNotOpen();
        if (block.timestamp < job.deadline) revert NotExpired();
        job.status = Status.Refunded;
        credits[job.requester] += job.deposit;
        emit JobRefunded(jobId, msg.sender, job.deposit);
    }

    function withdraw() external nonReentrant {
        uint256 amount = credits[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        credits[msg.sender] = 0;
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(msg.sender, amount);
    }

    function getJob(bytes32 jobId)
        external
        view
        returns (
            address requester,
            address[] memory providers,
            uint32 rowCount,
            uint256 unitPrice,
            uint256 deposit,
            bytes32 manifestHash,
            uint64 deadline,
            Status status
        )
    {
        Job storage job = jobs[jobId];
        return (
            job.requester,
            job.providers,
            job.rowCount,
            job.unitPrice,
            job.deposit,
            job.manifestHash,
            job.deadline,
            job.status
        );
    }
}
